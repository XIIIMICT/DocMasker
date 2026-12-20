"""
Private spool files for job inputs/results (ADR-0002).

Files are keyed by the opaque job id and never leave the private volume:
`<jobs_dir>/<job_id>.input` / `.keys` / `.result`. Writes are atomic
(temp file + os.replace), names are validated so a client cannot traverse
paths, and TTL sweeping removes every artifact of expired jobs.
"""

import errno
import fcntl
import hashlib
import os
import stat
import tempfile
import uuid
from collections.abc import Callable, Generator
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import TYPE_CHECKING

from src.private_workspace import private_workspace

if TYPE_CHECKING:
    from .models import Job


class ArtifactError(ValueError):
    """An artifact key is invalid or the artifact does not exist."""


class ArtifactStore:
    """Filesystem spool with atomic writes and id-scoped names."""

    def __init__(self, root: str | Path) -> None:
        self._root = Path(root)
        self._root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self._root.chmod(0o700)

    def _path(self, job_id: str, suffix: str) -> Path:
        # Job ids are uuid4 strings (hex + dashes, 36 chars). Never accept a
        # path as an artifact key — no traversal outside the spool directory.
        try:
            key = uuid.UUID(job_id)
        except ValueError, TypeError, AttributeError:
            msg = "Некорректный идентификатор задания."
            raise ArtifactError(msg) from None
        if str(key) != job_id or key.version != 4 or suffix not in {"input", "keys", "result", "error", "name", "kind"}:
            msg = "Некорректный идентификатор артефакта."
            raise ArtifactError(msg)
        return self._root / f"{job_id}.{suffix}"

    def path_for(self, job_id: str, suffix: str) -> Path:
        """Absolute path of a stored artifact (for streaming, no read into RAM)."""
        return self._path(job_id, suffix)

    def write(self, job_id: str, suffix: str, data: bytes) -> None:
        """Write `data` atomically (a crash never leaves a half-written file)."""
        target = self._path(job_id, suffix)
        fd, tmp = tempfile.mkstemp(prefix=f".{job_id}.", dir=str(self._root))
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            Path(tmp).replace(target)
        finally:
            leftover = Path(tmp)
            if leftover.exists():
                leftover.unlink()

    @contextmanager
    def prepare_result(self, job_id: str, data: bytes) -> Generator[Callable[[], None]]:
        """Stage before the DB transaction. Serialize only final rename and commit."""
        target = self._path(job_id, "result")
        with private_workspace(self._root, ".result-stage-") as directory:
            staged = Path(directory) / "result"
            with staged.open("wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            # A lost DB connection can roll a transaction back before its client
            # notices. Keep publishers ordered on the spool through commit.
            with (self._root / ".result-publication.lock").open("ab") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)

                def promote() -> None:
                    staged.replace(target)

                yield promote

    def write_office_input(self, job_id: str, original: Path, verified: bytes, digest: str) -> None:
        """Publish an independent dirent for an already flushed immutable Office original."""
        target = self._path(job_id, "input")
        try:
            os.link(original, target, follow_symlinks=False)
        except OSError as error:
            if error.errno not in {errno.EXDEV, errno.ENOENT, errno.EPERM, errno.EACCES, errno.ENOTSUP, errno.ENOSYS}:
                raise
            self.write(job_id, "input", verified)
        else:
            if not self._matches_office_input(target, len(verified), digest):
                target.unlink()
                self.write(job_id, "input", verified)

        # The verified bytes were flushed by OfficeStore or the copy above.
        # Persist the new name before allowing the DB staging row to be published.
        directory = os.open(self._root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)

    @staticmethod
    def _matches_office_input(path: Path, size: int, digest: str) -> bool:
        try:
            fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
        except OSError as error:
            if error.errno == errno.ELOOP:
                return False
            raise
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            return (
                stat.S_ISREG(info.st_mode)
                and info.st_uid == os.geteuid()
                and not info.st_mode & 0o077
                and info.st_size == size
                and hashlib.file_digest(stream, "sha256").hexdigest() == digest
            )

    def copy_from(self, job_id: str, suffix: str, src: Path) -> None:
        """
        Atomically copy a staged upload into the spool in bounded chunks.

        The whole file is never materialised in one `bytes` object (§8.5/§10);
        use this on the job-submit path instead of `read_staged` + `write`.
        """
        target = self._path(job_id, suffix)
        fd, tmp = tempfile.mkstemp(prefix=f".{job_id}.", dir=str(self._root))
        try:
            with os.fdopen(fd, "wb") as out, src.open("rb") as source:
                while True:
                    chunk = source.read(64 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
                out.flush()
                os.fsync(out.fileno())
            Path(tmp).replace(target)
        finally:
            leftover = Path(tmp)
            if leftover.exists():
                leftover.unlink()

    def read(self, job_id: str, suffix: str) -> bytes:
        """Read an artifact, or raise `ArtifactError` when it is gone."""
        path = self._path(job_id, suffix)
        try:
            return path.read_bytes()
        except FileNotFoundError as error:
            msg = "Результат задания недоступен (истёк срок хранения)."
            raise ArtifactError(msg) from error

    def exists(self, job_id: str, suffix: str) -> bool:
        """Whether the artifact still exists."""
        return self._path(job_id, suffix).is_file()

    def size(self, job_id: str, suffix: str) -> int:
        """Artifact size in bytes (0 when missing)."""
        path = self._path(job_id, suffix)
        return path.stat().st_size if path.is_file() else 0

    def delete(self, job_id: str) -> None:
        """Remove every artifact of a job (TTL / cancellation cleanup)."""
        for suffix in ("input", "keys", "result", "error", "name", "kind"):
            path = self._path(job_id, suffix)
            with suppress(FileNotFoundError):
                path.unlink()


def cleanup_artifacts(store: ArtifactStore, jobs: list[Job]) -> int:
    """Delete artifacts of terminal/expired jobs; returns removed job count."""
    removed = 0
    for job in jobs:
        store.delete(job.id)
        removed += 1
    return removed
