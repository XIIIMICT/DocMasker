"""Private opaque-id artifact storage for confirmed document reviews."""

from __future__ import annotations

import hashlib
import os
import re
import stat
import tempfile
from contextlib import suppress
from pathlib import Path

from src.office.repository import OfficeNotFoundError, OfficeRepository

_NAME = re.compile(
    r"(?:name\.txt|handoff\.json|original\.(?:docx|xlsx|xlsm|rtf|pdf)|normalized\.(?:docx|xlsx|pdf)|"
    r"analysis-[a-f0-9]{64}\.json|decisions-[a-f0-9]{64}\.json|normalized-[a-f0-9]{64}\.(?:docx|xlsx)|"
    r"result-[a-f0-9]{64}\.(?:docx|xlsx|pdf)|keys-[a-f0-9]{64}\.yaml)\Z"
)


def digest(data: bytes) -> str:
    """Return a non-reversible content checksum for internal binding."""
    return hashlib.sha256(data).hexdigest()


class OfficeStore:
    """Keep private workflow artifacts under server-generated identifiers."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root) / "office-reviews"
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        with suppress(OSError):
            self.root.chmod(0o700)

    def directory(self, identifier: str) -> Path:
        """Resolve an opaque document directory without following a symlink."""
        OfficeRepository.identity(identifier)
        directory = self.root / identifier
        if directory.is_symlink():
            raise OfficeNotFoundError
        return directory

    def path(self, identifier: str, name: str) -> Path:
        """Resolve only a fixed internal artifact name."""
        if not _NAME.fullmatch(name):
            raise OfficeNotFoundError
        return self.directory(identifier) / name

    def write(self, identifier: str, name: str, data: bytes) -> None:
        """Atomically publish bytes under a server-selected name."""
        target = self.path(identifier, name)
        # Only the initial upload may create a document directory. A late
        # reconciliation after deletion must never recreate private artifacts.
        if name.startswith("original."):
            target.parent.mkdir(mode=0o700, exist_ok=True)
        if target.parent.is_symlink():
            raise OfficeNotFoundError
        try:
            descriptor, temporary = tempfile.mkstemp(prefix=".write-", dir=target.parent)
        except FileNotFoundError:
            raise OfficeNotFoundError from None
        try:
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            Path(temporary).replace(target)
        finally:
            Path(temporary).unlink(missing_ok=True)

    def read(self, identifier: str, name: str, *, limit: int) -> bytes:
        """Read a bounded regular file and reject symlink or special-file swaps."""
        if limit < 0:
            msg = "Invalid artifact limit"
            raise ValueError(msg)
        path = self.path(identifier, name)
        nofollow = getattr(os, "O_NOFOLLOW", 0)
        nonblock = getattr(os, "O_NONBLOCK", 0)
        try:
            descriptor = os.open(path, os.O_RDONLY | nofollow | nonblock)
            with os.fdopen(descriptor, "rb") as stream:
                info = os.fstat(stream.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
                    raise OfficeNotFoundError
                data = stream.read(limit + 1)
                if len(data) > limit:
                    raise OfficeNotFoundError
                return data
        except OSError:
            raise OfficeNotFoundError from None

    def stored_bytes(self, identifier: str) -> int:
        """Count only approved regular artifacts in one document directory."""
        directory = self.directory(identifier)
        total = 0
        with suppress(FileNotFoundError):
            for path in directory.iterdir():
                if not _NAME.fullmatch(path.name):
                    continue
                with suppress(FileNotFoundError, OSError):
                    info = path.stat(follow_symlinks=False)
                    if stat.S_ISREG(info.st_mode):
                        total += info.st_size
        return total

    def delete(self, identifier: str) -> None:
        """Remove regular artifacts without descending into substituted paths."""
        directory = self.directory(identifier)
        if not directory.exists() and not directory.is_symlink():
            return
        if not directory.is_dir() or directory.is_symlink():
            raise OfficeNotFoundError
        for path in directory.iterdir():
            with suppress(FileNotFoundError):
                if path.is_file() or path.is_symlink():
                    path.unlink()
        with suppress(OSError):
            directory.rmdir()

    def remove(self, identifier: str, name: str) -> None:
        """Delete one previously published artifact by its allowlisted name."""
        with suppress(FileNotFoundError):
            self.path(identifier, name).unlink()
