"""
Private Unix-socket parser transport; no service credentials, DB or network.

The PostgreSQL worker owns queueing/retries. This service executes one fixed
request at a time; it does not persist a second task queue or publish results.
"""

from __future__ import annotations

import contextlib
import json
import os
import shutil
import signal
import socket
import struct
import subprocess
import sys
import time
import uuid
from pathlib import Path

import psutil

ROOT = Path(os.environ.get("OFFICE_WORK_ROOT", "/office-work")).resolve()
APP = Path(__file__).resolve().parents[2]
MAX_DISK = 256 * 1024**2
MEMORY = 1024 * 1024**2
MAX_SECONDS = 120


def _send(connection: socket.socket, payload: dict) -> None:
    connection.sendall(json.dumps(payload).encode() + b"\n")


def _execute(directory: Path) -> dict:
    request_path = directory / "request.json"
    if request_path.is_symlink() or request_path.stat().st_size > 4 * 1024**2:
        raise ValueError
    request = json.loads(request_path.read_bytes())
    if not isinstance(request, dict) or (os.environ.get("OFFICE_SINGLE_USE") == "1") != (request.get("strict") is True):
        raise ValueError
    profile = "strict" if os.environ.get("OFFICE_SINGLE_USE") == "1" else os.environ.get("OFFICE_PROFILE", "basic")
    if request.get("processing_profile", "strict" if request.get("strict") else "basic") != profile:
        raise ValueError
    pdf = os.environ.get("OFFICE_PDF_ONLY") == "1"
    if pdf != (request.get("kind") == "pdf"):
        raise ValueError
    requested = request.get("limits", {})
    bounds = {
        "seconds": (10, 300, MAX_SECONDS),
        "memory": (256 * 1024**2, 2048 * 1024**2, MEMORY),
        "cpu": (5, 120, 60),
        "disk": (100 * 1024**2, 512 * 1024**2, MAX_DISK),
    }
    if pdf:
        bounds.update(seconds=(10, 900, 900), cpu=(5, 600, 600), memory=(256 * 1024**2, 768 * 1024**2, 768 * 1024**2))
    limits = {}
    for key, (minimum, maximum, default) in bounds.items():
        value = requested.get(key, default)
        if type(value) is not int or not minimum <= value <= maximum:
            raise ValueError
        limits[key] = value
    temporary = directory / "tmp"
    temporary.mkdir(mode=0o700, exist_ok=True)
    environment = {
        "PATH": f"{sys.prefix}/bin:/usr/local/bin:/usr/bin:/bin",
        "HOME": str(temporary),
        "TMPDIR": str(temporary),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "PYTHONUTF8": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "OMP_NUM_THREADS": "1",
        **({"DOCMASKER_NATIVE_CHILD": "1", "OMP_THREAD_LIMIT": "1"} if pdf else {}),
        "SAL_USE_VCLPLUGIN": "svp",
        "SAL_DISABLE_OPENCL": "1",
        "MASKING_CONFIG_DIR": str(directory / "config"),
    }
    policy = {
        "workspace": str(directory),
        "read_directories": [str(APP)],
        "read_paths": [
            "/usr",
            "/lib",
            "/lib64",
            "/etc/ld.so.cache",
            "/etc/fonts",
            "/opt/libreoffice26.8",
            "/proc/self",
            str(APP / "src"),
            sys.prefix,
        ],
        "memory": max(2 * 1024**3, limits["memory"]),
        "cpu": limits["cpu"],
        "file_bytes": limits["disk"],
        "argv": [
            sys.executable,
            "-I",
            "-c",
            f"import sys; sys.path.insert(0, {str(APP)!r}); from src.office.engine_worker import main; main()",
        ],
    }
    policy_path = directory / "policy.json"
    policy_path.write_text(json.dumps(policy))
    policy_path.chmod(0o600)
    started, peak = time.monotonic(), 0
    code = "native_error"
    process = subprocess.Popen(  # noqa: S603 - fixed trusted launcher and policy path
        [sys.executable, "-I", str(APP / "src/office/isolation.py"), str(policy_path)],
        env=environment,
        cwd=directory,
        close_fds=True,
        start_new_session=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        while process.poll() is None:
            if (directory / "cancel").exists():
                code = "cancelled"
                break
            if time.monotonic() - started > limits["seconds"]:
                code = "native_timeout"
                break
            try:
                family = [psutil.Process(process.pid), *psutil.Process(process.pid).children(recursive=True)]
                rss = sum(p.memory_info().rss for p in family if p.is_running())
                peak = max(peak, rss)
                if rss > limits["memory"] or len(family) > 16:
                    code = "native_memory_limit"
                    break
                if sum(p.cpu_times().user + p.cpu_times().system for p in family if p.is_running()) > limits["cpu"]:
                    code = "native_timeout"
                    break
                if sum(p.lstat().st_size for p in directory.rglob("*") if not p.is_symlink()) > limits["disk"]:
                    code = "native_disk_limit"
                    break
            except psutil.Error, FileNotFoundError:
                pass
            time.sleep(0.1)
        else:
            code = "ok" if process.returncode == 0 else "native_error"
    finally:
        # Also remove background descendants after the main interpreter exits.
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        process.wait(timeout=5)
    return {"ok": code == "ok", "code": code, "elapsed_ms": int((time.monotonic() - started) * 1000), "peak_rss": peak}


def _receive(connection: socket.socket) -> str:
    request = bytearray()
    while b"\n" not in request:
        chunk = connection.recv(64)
        if not chunk or len(request) + len(chunk) > 37:
            raise ValueError
        request.extend(chunk)
    identifier = bytes(request).decode("ascii")
    if not identifier.endswith("\n") or len(identifier) != 37:
        raise ValueError
    return identifier[:-1]


def _sweep() -> None:
    # A disconnected client cannot leave private parser output indefinitely.
    # The supervisor is serial, so no child is running during this sweep.
    for directory in ROOT.iterdir():
        if directory.is_symlink() or not directory.is_dir():
            continue
        with contextlib.suppress(ValueError, OSError):
            if str(uuid.UUID(directory.name)) != directory.name:
                continue
            if time.time() - directory.stat().st_mtime > 360:
                shutil.rmtree(directory)


def main() -> None:
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    once = os.environ.get("OFFICE_SINGLE_USE") == "1"
    socket_path = ROOT / ("once.sock" if once else "runner.sock")
    if socket_path.exists():
        socket_path.unlink()
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
        server.bind(str(socket_path))
        socket_path.chmod(0o600)
        server.listen(16)
        server.settimeout(10)
        while True:
            _sweep()
            try:
                connection, _ = server.accept()
            except TimeoutError:
                continue
            with connection:
                try:
                    credentials = struct.unpack("3i", connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
                    if credentials[1] != os.getuid():
                        raise ValueError  # noqa: TRY301 - fixed local protocol refusal
                    connection.settimeout(5)
                    if once:
                        server.close()
                        socket_path.unlink(missing_ok=True)
                        connection.sendall(b"1")
                    identifier = _receive(connection)
                    parsed = uuid.UUID(identifier)
                    if str(parsed) != identifier or parsed.version != 4:
                        raise ValueError  # noqa: TRY301 - fixed local protocol refusal
                    directory = ROOT / identifier
                    if not directory.is_dir() or directory.is_symlink() or directory.stat().st_uid != os.getuid():
                        raise ValueError  # noqa: TRY301 - fixed local protocol refusal
                    connection.settimeout(310)
                    _send(connection, _execute(directory))
                except OSError, ValueError, TimeoutError, subprocess.SubprocessError:
                    with contextlib.suppress(OSError):
                        _send(connection, {"ok": False, "code": "native_unavailable"})
            if once:
                return


if __name__ == "__main__":
    main()
