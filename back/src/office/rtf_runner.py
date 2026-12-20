"""Unix-socket supervisor for one confined RTF conversion at a time."""

from __future__ import annotations

import contextlib
import os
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

from src.office.rtf_wire import (
    CONVERT,
    HEADER,
    INVALID,
    MAGIC,
    MAX_INPUT,
    MAX_OUTPUT,
    OK,
    PROBE,
    UNAVAILABLE,
    check_peer,
    header,
    receive,
)

SOCKET = Path("/office-work/rtf.sock")
MAX_SECONDS = 120
_SAMPLE = rb"{\rtf1\ansi\ansicpg1251 DocMasker\par}"
_BUSY = threading.Lock()


def _wait(process: subprocess.Popen, connection: socket.socket | None) -> None:
    if sys.platform != "linux":
        raise PermissionError
    deadline = time.monotonic() + MAX_SECONDS
    try:
        while process.poll() is None:
            if time.monotonic() >= deadline:
                raise TimeoutError
            # A request has exactly one frame. EOF or further data cancels it.
            if connection is not None:
                if select.select([connection], [], [], 0.1)[0]:
                    raise ConnectionAbortedError
            else:
                time.sleep(0.1)
    finally:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        process.wait(timeout=5)


def _execute(source: bytes, connection: socket.socket | None = None) -> tuple[int, bytes]:
    if sys.platform != "linux":
        return UNAVAILABLE, b""
    with tempfile.TemporaryDirectory(dir="/tmp") as name:
        workspace = Path(name)
        (workspace / "upload").write_bytes(source)
        environment = {
            "PATH": "/app/.venv/bin:/usr/local/bin:/usr/bin:/bin",
            "HOME": name,
            "TMPDIR": name,
            "LANG": "C.UTF-8",
            "LC_ALL": "C.UTF-8",
            "OMP_THREAD_LIMIT": "1",
            "OMP_NUM_THREADS": "1",
            "SAL_USE_VCLPLUGIN": "svp",
            "SAL_DISABLE_OPENCL": "1",
        }
        argv = [
            sys.executable,
            "-I",
            "-B",
            "-c",
            "import sys; sys.path.insert(0, '/app'); from src.office.rtf_native import main; main()",
        ]
        with subprocess.Popen(  # noqa: S603 - fixed executable and arguments, no shell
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
            if process.returncode == 78:
                return UNAVAILABLE, b""
            if process.returncode != 0:
                return INVALID, b""
        descriptor = os.open(workspace / "result", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor, "rb") as stream:
            info = os.fstat(descriptor)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 1 <= info.st_size <= MAX_OUTPUT:
                return INVALID, b""
            output = stream.read(info.st_size)
            if len(output) != info.st_size or not output.startswith(b"PK\x03\x04"):
                return INVALID, b""
            return OK, output


def _reply(connection: socket.socket, status: int, data: bytes = b"") -> None:
    connection.sendall(HEADER.pack(MAGIC, status, len(data)))
    if data:
        connection.sendall(data)


def _handle_conversion(connection: socket.socket, size: int) -> None:
    try:
        with connection:
            source = receive(connection, size, deadline=time.monotonic() + 10)
            status, data = _execute(source, connection)
            _reply(connection, status, data)
    except OSError, ValueError, subprocess.SubprocessError:
        # The client treats a disconnect as unavailable. Never emit native
        # exception details, workspace paths or untrusted input.
        return
    finally:
        _BUSY.release()


def _dispatch(connection: socket.socket, *, ready: bool) -> None:
    delegated = False
    try:
        connection.settimeout(10.0)
        check_peer(connection)
        action, size = header(connection, time.monotonic() + 1)
        if not ready:
            _reply(connection, UNAVAILABLE)
        elif action == PROBE and not size:
            _reply(connection, OK)
        elif action != CONVERT or not 0 < size <= MAX_INPUT:
            _reply(connection, INVALID)
        elif _BUSY.acquire(blocking=False):
            try:
                threading.Thread(target=_handle_conversion, args=(connection, size), daemon=True).start()
                delegated = True
            except RuntimeError:
                _BUSY.release()
        else:
            _reply(connection, UNAVAILABLE)
    except OSError, ValueError:
        return
    finally:
        if not delegated:
            connection.close()


def main() -> None:
    os.umask(0o077)
    if sys.platform != "linux" or os.getuid() != 100 or os.getgid() != 101:
        raise SystemExit(78)
    # A successful canary checks the installed ABI, seccomp rules, pinned
    # converter build and actual RTF-to-DOCX handler, without user data.
    ready = False
    with contextlib.suppress(OSError, ValueError, subprocess.SubprocessError):
        ready = _execute(_SAMPLE)[0] == OK
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
        SOCKET.unlink(missing_ok=True)
        listener.bind(str(SOCKET))
        SOCKET.chmod(0o600)
        listener.listen(8)
        while True:
            connection, _ = listener.accept()
            _dispatch(connection, ready=ready)


if __name__ == "__main__":
    main()
