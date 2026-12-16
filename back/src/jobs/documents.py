"""Owner-scoped retention controls for jobs outside the Office workspace."""

from contextlib import suppress
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel

from src.auth.context import owner_id
from src.errors import ApiError
from src.masking.executor import run_blocking

from .dependencies import artifact_store, job_repository
from .models import JobKind, JobStatus
from .repository import JobNotFoundError
from .storage import ArtifactError

router = APIRouter()
_DOCUMENT_KINDS: tuple[JobKind, ...] = (
    "mask_file",
    "unmask_file",
    "review_docx",
    "apply_review",
    "review_xlsx",
    "review_pdf",
    "review_pdf_docx",
    "apply_pdf",
    "restore_pdf",
    "restore_original",
)


class RetainedDocument(BaseModel):
    id: str
    filename: str
    kind: JobKind
    status: JobStatus
    expires_at: float | None
    bytes: int


def _owner() -> str:
    actor = owner_id()
    if actor is None:
        code = "unauthorized"
        raise ApiError(code, "Войдите в систему.", 401)
    return actor


def _list_documents(actor: str) -> list[RetainedDocument]:
    store = artifact_store()
    result = []
    for job in job_repository().retained_documents(actor, _DOCUMENT_KINDS):
        filename = ""
        with suppress(ArtifactError):
            name = store.read(job.id, "name").decode("utf-8", errors="replace")
            filename = "".join(char for char in name.replace("\\", "/").rsplit("/", 1)[-1] if char.isprintable())[:255]
        size = 0
        for suffix in ("input", "keys", "result"):
            with suppress(FileNotFoundError):
                size += store.size(job.id, suffix)
        result.append(
            RetainedDocument(
                id=job.id,
                filename=filename,
                kind=job.kind,
                status=job.status,
                expires_at=None if job.is_active else job.expires_at,
                bytes=size,
            )
        )
    return result


@router.get("/documents")
async def documents(response: Response) -> list[RetainedDocument]:
    """List the current session's retained jobs without results or recovery keys."""
    response.headers["Cache-Control"] = "no-store"
    return await run_blocking(_list_documents, _owner())


def _delete_document(job_id: str, actor: str) -> bool:
    pending = job_repository().expire_document(job_id, actor, _DOCUMENT_KINDS)
    if pending:
        return True
    try:
        artifact_store().delete(job_id)
    except OSError:
        # Access has already been revoked. The existing expired-job GC retries cleanup.
        return True
    return False


@router.delete("/{job_id}/artifacts")
async def delete_document(job_id: str, response: Response) -> dict[str, bool]:
    """Remove retained artifacts, or let the worker finish cancellation first."""
    response.headers["Cache-Control"] = "no-store"
    try:
        identifier = str(UUID(job_id))
        pending = await run_blocking(_delete_document, identifier, _owner())
    except (ValueError, JobNotFoundError) as error:
        code = "job_not_found"
        raise ApiError(code, "Документ недоступен.", 404) from error
    return {"deletion_pending": pending}
