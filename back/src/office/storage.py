"""Private, opaque-id Office files; no parser ever mounts this directory."""

from __future__ import annotations

import contextlib
import fcntl
import hashlib
import os
import re
import stat
import tempfile
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path

from src.office.repository import OfficeMissingError, OfficeRepository

_NAME = re.compile(
    r"(?:original|metadata\.json|manifest\.json|plan\.json|error(?:-[a-f0-9-]{36}-[0-9]+)?\.json|source\.docx|review\.json|decisions-[a-f0-9]{64}\.json|prepared-[a-f0-9]{64}\.(?:docx|yaml))\Z"
)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class OfficeStore:
    def __init__(self, root: str | Path) -> None:
        self.root = Path(root) / "office-reviews"
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.root.chmod(0o700)

    def directory(self, identifier: str) -> Path:
        OfficeRepository.identity(identifier)
        directory = self.root / identifier
        if directory.is_symlink():
            raise OfficeMissingError
        return directory

    @contextmanager
    def lock(self, identifier: str) -> Generator[None]:
        OfficeRepository.identity(identifier)
        fd = os.open(self.root / f".{identifier}.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "wb") as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            yield

    def path(self, identifier: str, name: str) -> Path:
        if not _NAME.fullmatch(name):
            raise OfficeMissingError
        return self.directory(identifier) / name

    def write(self, identifier: str, name: str, data: bytes) -> None:
        target = self.path(identifier, name)
        target.parent.mkdir(mode=0o700, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".write-", dir=target.parent)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            Path(tmp).replace(target)
        finally:
            Path(tmp).unlink(missing_ok=True)

    def read(self, identifier: str, name: str, limit: int = 40 * 1024**2) -> bytes:
        try:
            fd = os.open(self.path(identifier, name), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(stream.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
                    raise OfficeMissingError
                value = stream.read(limit + 1)
                if len(value) > limit:
                    raise OfficeMissingError
                return value
        except OSError:
            raise OfficeMissingError from None

    def stored_bytes(self, identifier: str) -> int:
        total = 0
        with contextlib.suppress(FileNotFoundError):
            for path in self.directory(identifier).iterdir():
                if not _NAME.fullmatch(path.name):
                    continue
                with contextlib.suppress(FileNotFoundError):
                    info = path.stat(follow_symlinks=False)
                    if stat.S_ISREG(info.st_mode):
                        total += info.st_size
        return total

    def delete(self, identifier: str) -> None:
        # Trusted writers only. Do not follow a substituted parser-owned tree.
        directory = self.directory(identifier)
        if directory.is_dir():
            for path in directory.iterdir():
                if path.is_file() or path.is_symlink():
                    path.unlink(missing_ok=True)
            directory.rmdir()
