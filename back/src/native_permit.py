"""Credential-free transport for locked, empty capacity files."""

import ctypes
import fcntl
import os
import signal
import socket
import stat
import time
from collections.abc import Generator
from contextlib import ExitStack, contextmanager, suppress
from pathlib import Path

_HANDSHAKE = b"G"
_MAX_LOCKS = 6


def send_permits(connection: socket.socket, descriptors: tuple[int, ...]) -> None:
    socket.send_fds(connection, [_HANDSHAKE], list(descriptors))


@contextmanager
def receive_permits(connection: socket.socket) -> Generator[tuple[int, ...]]:
    data, fds, flags, _ = socket.recv_fds(connection, 1, _MAX_LOCKS)
    try:
        if data != _HANDSHAKE or not fds or flags & socket.MSG_CTRUNC:
            raise ValueError
        for fd in fds:
            os.set_inheritable(fd, False)  # noqa: FBT003 - positional-only OS API
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise ValueError
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield tuple(fds)
    finally:
        for fd in fds:
            os.close(fd)


@contextmanager
def guarded(descriptors: tuple[int, ...]) -> Generator[None]:
    """Mark permits dirty until confirmed termination; survive supervisor crashes."""
    if any(os.fstat(fd).st_size for fd in descriptors):
        raise BlockingIOError
    for fd in descriptors:
        os.pwrite(fd, b"1", 0)
    yield
    for fd in descriptors:
        os.ftruncate(fd, 0)


def become_subreaper() -> None:
    # Linux PR_SET_CHILD_SUBREAPER: detached grandchildren reparent here on exit.
    if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:
        raise OSError


def reap_descendants() -> None:
    """Reap adopted children in a single-request supervisor before clearing permits."""
    import psutil  # noqa: PLC0415

    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if pid:
            continue
        # Children may have made a new process group. Enumerate direct children
        # after adoption; any surviving descendants are adopted in turn.
        for child in psutil.Process().children():
            with suppress(psutil.NoSuchProcess):
                child.send_signal(signal.SIGKILL)
        time.sleep(0.01)


def reconcile_offline(root: Path) -> int:
    """Clear known tombstones after host-side verification of namespace shutdown."""
    directory = root / ".native-capacity"
    if directory.is_symlink():
        raise ValueError
    names = {
        f"{family}-{profile}-{slot}"
        for family in ("generic", "office", "pdf")
        for profile in ("basic", "enhanced", "strict", "legacy")
        for slot in (0, 1)
    } | {"all-pdf", "all-strict", "native-0", "native-1"}
    paths = list(directory.iterdir()) if directory.exists() else []
    if any(path.name not in names for path in paths):
        raise ValueError
    pdf = root / ".pdf-processing.lock"
    if pdf.exists():
        paths.append(pdf)
    dirty: list[int] = []
    with ExitStack() as stack:
        for path in paths:
            fd = os.open(path, os.O_RDWR | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC)
            stack.callback(os.close, fd)
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            value = os.read(fd, 2)
            if value == b"1":
                dirty.append(fd)
            elif value:
                raise ValueError
        for fd in dirty:
            os.ftruncate(fd, 0)
    return len(dirty)
