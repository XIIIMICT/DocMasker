"""Optimistic, owner-scoped PDF drafts backed by private spool artifacts."""

import hashlib
import json
import os
import stat
import tempfile
import uuid
from contextlib import suppress
from pathlib import Path
from typing import Any

from sqlalchemy import func, or_, select, update

from src.errors import ApiError
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.repository import JobNotFoundError
from src.jobs.schema import jobs

from .requests import read_review, result_path
from .schema import pdf_drafts

MAX_DRAFT = 4 * 1024**2


def _review(owner: str, identifier: str) -> tuple[Any, dict[str, Any]]:
    try:
        job, path = result_path(owner, identifier, {"review_pdf", "review_pdf_docx"})
        return job, read_review(path)
    except JobNotFoundError, ValueError, OSError:
        msg = "job_not_found"
        raise ApiError(msg, "Проверка PDF не найдена.", 404) from None


def get(owner: str, identifier: str) -> dict[str, Any]:
    job, _ = _review(owner, identifier)
    with job_repository().engine.connect() as connection:
        row = (
            connection.execute(
                select(pdf_drafts).where(pdf_drafts.c.job_id == uuid.UUID(job.id), pdf_drafts.c.owner_sub == owner)
            )
            .mappings()
            .first()
        )
    if row is None:
        return {"revision": 0, "draft": None}
    try:
        path = artifact_store().pdf_draft_path(job.id, row["draft_digest"])
        if path.is_symlink():
            raise ValueError  # noqa: TRY301
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0))
        with os.fdopen(descriptor, "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise ValueError  # noqa: TRY301
            data = stream.read(MAX_DRAFT + 1)
        if len(data) > MAX_DRAFT or hashlib.sha256(data).hexdigest() != row["draft_digest"]:
            raise ValueError  # noqa: TRY301
        draft = json.loads(data)
        if not isinstance(draft, dict):
            raise ValueError  # noqa: TRY004, TRY301
        return {"revision": row["revision"], "draft": draft}
    except OSError, ValueError, TypeError:
        msg = "pdf_draft_unavailable"
        raise ApiError(msg, "Не удалось открыть сохранённые исправления PDF.", 409) from None


def save(owner: str, identifier: str, revision: int, draft: dict[str, Any]) -> dict[str, Any]:
    job, review = _review(owner, identifier)
    if draft.get("analysis_id") != review.get("analysis_id") or draft.get("source_sha256") != review.get(
        "source_sha256"
    ):
        msg = "pdf_stale_review"
        raise ApiError(msg, "Документ или проверка изменились. Обновите страницу.", 409)
    if set(draft) != {"analysis_id", "source_sha256", "checked", "decisions", "pages", "reversible"}:
        msg = "pdf_invalid_draft"
        raise ApiError(msg, "Не удалось сохранить исправления PDF.", 422)
    if (
        not isinstance(draft["checked"], dict)
        or not isinstance(draft["decisions"], list)
        or not isinstance(draft["pages"], list)
        or type(draft["reversible"]) is not bool
    ):
        msg = "pdf_invalid_draft"
        raise ApiError(msg, "Не удалось сохранить исправления PDF.", 422)
    originals = review.get("pages", [])
    expected_pages = {str(page["page"]): page for page in originals}
    if (
        len(draft["pages"]) != len(originals)
        or len(draft["decisions"]) > 5000
        or any(not isinstance(item, dict) for item in draft["decisions"])
        or any(key not in expected_pages or type(value) is not bool for key, value in draft["checked"].items())
    ):
        msg = "pdf_invalid_draft"
        raise ApiError(msg, "Не удалось сохранить исправления PDF.", 422)
    for candidate, original in zip(draft["pages"], originals, strict=True):
        if (
            not isinstance(candidate, dict)
            or set(candidate) != {"page", "raster_sha256", "blocks"}
            or candidate["page"] != original["page"]
            or candidate["raster_sha256"] != original["raster_sha256"]
            or not isinstance(candidate["blocks"], list)
            or len(candidate["blocks"]) > 5000
        ):
            msg = "pdf_invalid_draft"
            raise ApiError(msg, "Не удалось сохранить исправления PDF.", 422)
    data = json.dumps(draft, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    if len(data) > MAX_DRAFT:
        msg = "pdf_edit_limit"
        raise ApiError(msg, "Слишком много исправлений PDF.", 413)
    digest = hashlib.sha256(data).hexdigest()
    store = artifact_store()
    descriptor, name = tempfile.mkstemp(prefix=".dm-pdf-draft-", dir=store.root)
    temporary = Path(name)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        with job_repository().engine.begin() as connection:
            now = func.clock_timestamp()
            active = connection.execute(
                select(jobs.c.id)
                .where(
                    jobs.c.id == uuid.UUID(job.id),
                    jobs.c.owner_sub == owner,
                    jobs.c.status == "succeeded",
                    jobs.c.result_artifact == job.result_key,
                    or_(jobs.c.result_expires_at.is_(None), jobs.c.result_expires_at > now),
                )
                .with_for_update()
            ).first()
            if active is None:
                msg = "job_not_found"
                raise ApiError(msg, "Проверка PDF не найдена.", 404)
            current = connection.execute(
                select(pdf_drafts.c.revision).where(
                    pdf_drafts.c.job_id == uuid.UUID(job.id), pdf_drafts.c.owner_sub == owner
                )
            ).scalar_one_or_none()
            if (current or 0) != revision:
                msg = "pdf_draft_conflict"
                raise ApiError(msg, "Исправления изменились в другой вкладке. Откройте проверку заново.", 409)
            temporary.replace(store.pdf_draft_path(job.id, digest))
            if current is None:
                connection.execute(
                    pdf_drafts.insert().values(
                        job_id=uuid.UUID(job.id), owner_sub=owner, revision=1, draft_digest=digest, updated_at=now
                    )
                )
            else:
                connection.execute(
                    update(pdf_drafts)
                    .where(pdf_drafts.c.job_id == uuid.UUID(job.id), pdf_drafts.c.owner_sub == owner)
                    .values(revision=current + 1, draft_digest=digest, updated_at=now)
                )
        return {"revision": revision + 1, "draft": draft}
    finally:
        with suppress(OSError):
            temporary.unlink(missing_ok=True)
