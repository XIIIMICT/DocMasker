"""Host-local physical capacity on the private, shared jobs spool."""

import fcntl
import os
import stat
import uuid
from collections.abc import Generator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path

from src.config import Settings


@dataclass
class PhysicalGuard:
    family: str
    profile: str
    slot: int
    descriptors: tuple[int, ...]
    reservation_token: uuid.UUID | None = None

    def close(self) -> None:
        # Never LOCK_UN. A live supervisor can hold the same open description.
        descriptors, self.descriptors = self.descriptors, ()
        for fd in descriptors:
            os.close(fd)

    @contextmanager
    def activate(self) -> Generator[None]:
        with current_guard.set(self):
            yield


current_guard: ContextVar[PhysicalGuard | None] = ContextVar("physical_guard", default=None)


pdf_spool_lock: ContextVar[int | None] = ContextVar("pdf_spool_lock", default=None)


def _directory(settings: Settings) -> Path:
    path = Path(settings.jobs_dir) / ".native-capacity"
    path.mkdir(mode=0o700, exist_ok=True)
    return path


def _pin(path: Path) -> int | None:
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        parent = os.fstat(directory)
        if parent.st_uid != os.getuid() or parent.st_mode & 0o077:
            raise PermissionError
        fd = os.open(
            path.name, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK, 0o600, dir_fd=directory
        )
    finally:
        os.close(directory)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid():
            raise PermissionError  # noqa: TRY301 - refuse unsafe capacity inode
        if not info.st_size:
            return fd
    except BlockingIOError:
        pass
    except BaseException:
        os.close(fd)
        raise
    os.close(fd)
    return None


def _slot_name(family: str, profile: str, slot: int) -> str:
    if (
        family not in {"office", "pdf", "generic"}
        or profile not in {"basic", "enhanced", "strict", "legacy"}
        or slot < 0
    ):
        raise ValueError
    return f"{family}-{profile}-{slot}"


def held(settings: Settings, family: str, profile: str, slot: int) -> bool:
    fd = _pin(_directory(settings) / _slot_name(family, profile, slot))
    if fd is None:
        return True
    os.close(fd)
    return False


def try_acquire(settings: Settings, family: str, profile: str, slot: int) -> PhysicalGuard | None:
    directory = _directory(settings)
    names = [_slot_name(family, profile, slot)]
    if family == "pdf":
        names.append("all-pdf")
    if profile == "strict":
        names.append("all-strict")
    acquired: list[int] = []
    try:
        for name in names:
            fd = _pin(directory / name)
            if fd is None:
                return None
            acquired.append(fd)
        if family != "generic":
            for index in range(2):
                fd = _pin(directory / f"native-{index}")
                if fd is not None:
                    acquired.append(fd)
                    break
            else:
                return None
        guard = PhysicalGuard(family, profile, slot, tuple(acquired))
        acquired.clear()
        return guard
    finally:
        for fd in acquired:
            os.close(fd)
