"""Private socket supervisor for isolated PDF parsing and OCR."""

import contextlib
import os
import re
import select
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from .wire import (
    HEADER,
    INVALID,
    MAGIC,
    MAX_REQUEST,
    MAX_RESPONSE,
    OK,
    PROBE,
    RUN,
    UNAVAILABLE,
    check_peer,
    header,
    receive,
)

KIND = os.getenv("DOCMASKER_RUNNER_KIND", "pdf")
if KIND not in {"pdf", "office"}:
    raise SystemExit(78)
SINGLE_USE = os.getenv("PDF_SINGLE_USE") == "1" if KIND == "pdf" else os.getenv("OFFICE_SINGLE_USE") == "1"
ROOT = Path(os.getenv("PDF_WORK_ROOT", "/pdf-work") if KIND == "pdf" else os.getenv("OFFICE_WORK_ROOT", "/office-work"))
SOCKET = ROOT / ("once.sock" if SINGLE_USE else "pdf.sock" if KIND == "pdf" else "engine.sock")
MAX_SECONDS = 930
_BUSY = threading.Lock()
_STOP = threading.Event()


def _wait(process: subprocess.Popen, connection: socket.socket | None) -> None:
    deadline = time.monotonic() + MAX_SECONDS
    try:
        while process.poll() is None:
            if time.monotonic() >= deadline:
                raise TimeoutError
            if connection is not None and select.select([connection], [], [], 0.1)[0]:
                raise ConnectionAbortedError
            if connection is None:
                time.sleep(0.1)
    finally:
        with contextlib.suppress(ProcessLookupError):
            getattr(os, "killpg")(process.pid, getattr(signal, "SIGKILL"))  # noqa: B009
        process.wait(timeout=5)


def _execute(workspace: Path, action: str, connection: socket.socket | None = None) -> int:
    environment = {
        "PATH": "/app/.venv/bin:/usr/local/bin:/usr/bin:/bin",
        "HOME": str(workspace),
        "TMPDIR": str(workspace),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "TESSDATA_PREFIX": "/usr/share/tesseract-ocr/5/tessdata",
        "OMP_THREAD_LIMIT": "1",
        "OMP_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "SAL_USE_VCLPLUGIN": "svp",
        "SAL_DISABLE_OPENCL": "1",
    }
    argv = [
        sys.executable,
        "-I",
        "-B",
        "-c",
        (
            "import sys; sys.path.insert(0, '/app'); from src.pdf_ocr.native import main; main()"
            if KIND == "pdf"
            else "import sys; sys.path.insert(0, '/app'); from src.office.engine_native import main; main()"
        ),
        action,
    ]
    with subprocess.Popen(  # noqa: S603 - fixed executable and environment
        argv,
        env=environment,
        cwd=workspace,
        close_fds=True,
        start_new_session=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ) as process:
        _wait(process, connection)
        return process.returncode


def _send(connection: socket.socket, code: int, data: bytes = b"") -> None:
    connection.sendall(HEADER.pack(MAGIC, code, len(data)))
    if data:
        connection.sendall(data)


def _read_small(path: Path, limit: int) -> bytes:
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW") | getattr(os, "O_NONBLOCK"))  # noqa: B009
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit:
            raise ValueError
        return stream.read(limit + 1)


def _handle(connection: socket.socket, size: int) -> None:
    try:
        with connection, tempfile.TemporaryDirectory(dir="/tmp", prefix="pdf-") as temporary:
            workspace = Path(temporary)
            deadline = time.monotonic() + 120
            remaining = size
            with (workspace / "request.zip").open("xb") as output:
                while remaining:
                    chunk = receive(connection, min(remaining, 256 * 1024), deadline=deadline)
                    output.write(chunk)
                    remaining -= len(chunk)
            code = _execute(workspace, "run", connection)
            if code == 78:
                _send(connection, UNAVAILABLE)
                return
            if code != 0:
                try:
                    failure = _read_small(workspace / "failure", 64)
                except OSError, ValueError:
                    failure = b""
                if not re.fullmatch(rb"pdf_[a-z0-9_]{1,60}", failure):
                    failure = b"pdf_processing_failed"
                _send(connection, INVALID, failure)
                return
            flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW") | getattr(os, "O_NONBLOCK")  # noqa: B009
            descriptor = os.open(workspace / "result.zip", flags)
            with os.fdopen(descriptor, "rb") as stream:
                info = os.fstat(descriptor)
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 1 <= info.st_size <= MAX_RESPONSE:
                    _send(connection, INVALID, b"pdf_processing_failed")
                    return
                connection.sendall(HEADER.pack(MAGIC, OK, info.st_size))
                while chunk := stream.read(256 * 1024):
                    connection.sendall(chunk)
    except OSError, ValueError, subprocess.SubprocessError:
        return
    finally:
        _BUSY.release()
        if SINGLE_USE:
            _STOP.set()


def _dispatch(connection: socket.socket, fingerprint: bytes | None) -> None:
    delegated = False
    try:
        connection.settimeout(120.0)
        check_peer(connection)
        action, size = header(connection, time.monotonic() + 2)
        if fingerprint is None:
            _send(connection, UNAVAILABLE)
        elif action == PROBE and not size:
            _send(connection, OK, fingerprint)
        elif action != RUN or not 0 < size <= MAX_REQUEST:
            _send(connection, INVALID, b"pdf_invalid_request")
        elif _BUSY.acquire(blocking=False):
            try:
                if SINGLE_USE:
                    _STOP.set()
                threading.Thread(target=_handle, args=(connection, size), daemon=not SINGLE_USE).start()
                delegated = True
            except RuntimeError:
                _BUSY.release()
        else:
            _send(connection, UNAVAILABLE)
    except OSError, ValueError:
        return
    finally:
        if not delegated:
            connection.close()


def main() -> None:
    os.umask(0o077)
    if sys.platform != "linux" or os.getuid() != 100 or os.getgid() != 101:
        raise SystemExit(78)
    fingerprint: bytes | None = None
    with (
        contextlib.suppress(OSError, ValueError, subprocess.SubprocessError),
        tempfile.TemporaryDirectory(dir="/tmp") as name,
    ):
        workspace = Path(name)
        if _execute(workspace, "probe") == 0:
            candidate = _read_small(workspace / "probe", 64)
            if re.fullmatch(rb"[a-f0-9]{64}", candidate):
                fingerprint = candidate
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
        SOCKET.unlink(missing_ok=True)
        listener.bind(str(SOCKET))
        SOCKET.chmod(0o600)
        listener.listen(8)
        listener.settimeout(1.0)
        while not _STOP.is_set():
            try:
                connection, _ = listener.accept()
            except TimeoutError:
                continue
            _dispatch(connection, fingerprint)
    SOCKET.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
