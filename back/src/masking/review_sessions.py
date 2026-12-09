"""Private, TTL-bound source files shared by the review endpoints."""

from __future__ import annotations

import os
import re
import time
import uuid
import zipfile
from functools import lru_cache
from pathlib import Path

from src.auth.context import owner_id
from src.config import get_settings


class ReviewSessionError(ValueError):
    """A review session is invalid, expired or unavailable."""


class ReviewSessionStore:
    """Keep one immutable source copy in the private job volume until TTL."""

    _ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")

    def __init__(self, root: str | Path, *, ttl_seconds: float) -> None:
        self.root = Path(root) / "review-sessions"
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.root.chmod(0o700)
        self.ttl_seconds = ttl_seconds

    def _path(self, session_id: str, extension: str) -> Path:
        if not self._ID.fullmatch(session_id) or extension not in {"docx", "xlsx"}:
            raise ReviewSessionError("Сеанс проверки недоступен. Загрузите документ заново.")
        directory = self.root
        owner = owner_id()
        if owner is not None:
            directory = self.root / owner
            directory.mkdir(mode=0o700, exist_ok=True)
        return directory / f"{session_id}.{extension}"

    def create(self, staged_path: Path, extension: str) -> str:
        """Atomically move a validated upload into the private session spool."""
        session_id = str(uuid.uuid4())
        destination = self._path(session_id, extension)
        staged_path.replace(destination)
        return session_id

    def read(self, session_id: str, extension: str) -> bytes:
        path = self._path(session_id, extension)
        try:
            with path.open("rb") as stream:
                stat = os.fstat(stream.fileno())
                if time.time() - stat.st_mtime > self.ttl_seconds:
                    path.unlink(missing_ok=True)
                    raise ReviewSessionError("Сеанс проверки истёк. Загрузите документ заново.")
                os.utime(path, None)
                return stream.read()
        except FileNotFoundError as error:
            raise ReviewSessionError("Сеанс проверки истёк. Загрузите документ заново.") from error
        except OSError as error:
            raise ReviewSessionError("Не удалось прочитать временный документ.") from error

    def delete(self, session_id: str, extension: str) -> None:
        self._path(session_id, extension).unlink(missing_ok=True)

    def cleanup_expired(self) -> int:
        """Remove expired review source copies without touching job artifacts."""
        cutoff = time.time() - self.ttl_seconds
        removed = 0
        for path in [*self.root.iterdir(), *self.root.glob("*/*")]:
            if path.suffix not in {".docx", ".xlsx"}:
                continue
            try:
                if path.stat().st_mtime <= cutoff:
                    path.unlink(missing_ok=True)
                    removed += 1
            except FileNotFoundError:
                continue
        # Keep empty owner namespaces: removing them races an in-flight create.
        return removed


@lru_cache(maxsize=1)
def review_session_store() -> ReviewSessionStore:
    settings = get_settings()
    return ReviewSessionStore(settings.jobs_dir, ttl_seconds=settings.jobs_ttl_seconds)


def validate_xlsx_path(path: Path, max_bytes: int) -> None:
    """Bound XLSX upload size and reject non-OOXML ZIPs before storing them."""
    if path.stat().st_size == 0:
        raise ReviewSessionError("Файл пуст.")
    if path.stat().st_size > max_bytes:
        raise ReviewSessionError("Файл Excel превышает допустимый размер.")
    try:
        with zipfile.ZipFile(path) as archive:
            infos = archive.infolist()
            if len(infos) > 10_000 or sum(item.file_size for item in infos) > max_bytes * 10:
                raise ReviewSessionError("Книга Excel превышает допустимый размер после распаковки.")
            if any(
                item.compress_size and item.file_size > max_bytes / 100 and item.file_size / item.compress_size > 1000
                for item in infos
            ):
                raise ReviewSessionError("Архив Excel отклонён как небезопасный.")
            names = {item.filename for item in infos}
            if "[Content_Types].xml" not in names or "xl/workbook.xml" not in names:
                raise ReviewSessionError("Файл не является корректной книгой Excel.")
            if archive.testzip() is not None:
                raise ReviewSessionError("Книга Excel повреждена.")
    except (OSError, zipfile.BadZipFile) as error:
        raise ReviewSessionError("Не удалось прочитать книгу Excel.") from error
