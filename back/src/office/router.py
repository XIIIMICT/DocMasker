"""Owner-checked confirmation and exact-original recovery endpoints."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, Request, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field

from src.config import get_settings
from src.errors import ApiError
from src.jobs.repository import JobQueueFullError
from src.jobs.routing import enqueue
from src.masking.docx_validation import upload_limits
from src.masking.executor import run_blocking
from src.masking.review_types import ReviewTypesError, parse_types, policy
from src.office import batches, service
from src.office.dependencies import office_repository
from src.office.recovery import MAX_KEYS, MAX_ORIGINAL
from src.office.repository import OfficeConflictError, OfficeMissingError
from src.uploads import UploadTooLargeError, cleanup, read_staged, stage_upload
lazy from src.jobs.schemas import JobAccepted


async def unique_fields(request: Request) -> None:
    if request.method != "POST" or not request.headers.get("content-type", "").lower().startswith(
        "multipart/form-data"
    ):
        return
    form = await request.form(max_files=2, max_fields=2)
    allowed = {"file", "keys"} if request.url.path.endswith("/restore-original") else {"file", "selected_types"}
    if any(key not in allowed or len(form.getlist(key)) != 1 for key in form):
        code = "invalid_multipart"
        raise ApiError(code, "Передайте один документ и один собственный ключ, без повторных и лишних полей.", 422)


router = APIRouter(prefix="/office", tags=["office"], dependencies=[Depends(unique_fields)])


def requested_types(raw: str | None) -> list[str]:
    try:
        return list(parse_types("docx", raw) or policy()["formats"]["docx"]["default"])
    except ReviewTypesError:
        code = "invalid_selected_types"
        raise ApiError(code, "Выберите хотя бы один поддерживаемый тип данных без повторов.", 422) from None


class Edit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(strict=True, ge=1)
    decisions: list[dict] = Field(max_length=10000)


class Confirm(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(strict=True, ge=1)
    allow_no_matches: bool = Field(default=False, strict=True)


async def guarded[**P, R](function: Callable[P, R], *args: P.args, **kwargs: P.kwargs) -> R:
    try:
        return await run_blocking(function, *args, **kwargs)
    except OfficeMissingError:
        msg = "office_not_found"
        raise ApiError(msg, "Документ недоступен или срок хранения истёк.", 404) from None
    except OfficeConflictError:
        msg = "office_conflict"
        raise ApiError(msg, "Документ изменён или ещё не подтверждён. Обновите проверку.", 409) from None
    except JobQueueFullError:
        msg = "queue_full"
        raise ApiError(msg, "Очередь заполнена. Повторите позднее.", 429) from None


@router.get("/features")
async def features() -> dict:
    settings = get_settings()
    return {
        "synthetic_only": settings.auth_access_mode == "temporary",
        "confirmation": settings.office_confirmation_enabled,
        "original_recovery": settings.original_recovery_enabled,
        "batch": settings.office_batch_enabled,
        "rtf": settings.rtf_import_enabled,
        "xlsm": settings.xlsm_import_enabled,
    }


@router.get("/documents")
async def documents() -> dict:
    service.enabled()
    rows = await guarded(lambda: office_repository().recent(service.actor()))
    return {"documents": [await guarded(service.state, str(row["id"])) for row in rows]}


@router.post("/documents", status_code=202)
async def upload(file: Annotated[UploadFile, File()], selected_types: Annotated[str | None, Form()] = None) -> dict:
    service.enabled()
    labels = await run_blocking(requested_types, selected_types)
    try:
        staged = await stage_upload(file)
    except UploadTooLargeError:
        msg = "file_too_large"
        raise ApiError(msg, "Файл больше 25 МиБ.", 413) from None
    try:
        data = await run_blocking(read_staged, staged)
        return await guarded(service.create, data, file.filename or "document.docx", labels)
    finally:
        await run_blocking(cleanup, staged)


@router.get("/documents/{document_id}")
async def document(document_id: str) -> dict:
    return await guarded(service.state, document_id)


@router.patch("/documents/{document_id}")
async def edit(document_id: str, request: Edit) -> dict:
    return await guarded(service.edit, document_id, request.revision, request.decisions)


@router.post("/documents/{document_id}/confirm", status_code=202)
async def confirm(document_id: str, request: Confirm) -> dict:
    return await guarded(
        service.launch, document_id, request.revision, "confirm", allow_no_matches=request.allow_no_matches
    )


@router.post("/documents/{document_id}/retry", status_code=202)
async def retry(document_id: str, request: Confirm) -> dict:
    return await guarded(service.launch, document_id, request.revision, "review")


@router.get("/documents/{document_id}/{kind}")
async def download(document_id: str, kind: str) -> Response:
    value, mime, filename = await guarded(service.artifact, document_id, kind)
    return Response(
        value,
        media_type=mime,
        headers={"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"},
    )


@router.delete("/documents/{document_id}")
async def delete(document_id: str) -> dict:
    return await guarded(service.delete, document_id)


@router.post("/restore-original", status_code=202)
async def restore(file: Annotated[UploadFile, File()], keys: Annotated[UploadFile, File()]) -> JobAccepted:
    service.enabled()
    service.actor()
    staged = []
    try:
        for item, limit in ((file, MAX_ORIGINAL), (keys, MAX_KEYS)):
            staged.append(await stage_upload(item, limits=replace(upload_limits(), max_upload_bytes=limit)))
        source, capsule = [await run_blocking(read_staged, item) for item in staged]
        return await guarded(enqueue, "restore_original", input_bytes=source, keys_bytes=capsule)
    except UploadTooLargeError:
        msg = "file_too_large"
        raise ApiError(msg, "Документ или ключ превышает допустимый размер.", 413) from None
    finally:
        for item in staged:
            await run_blocking(cleanup, item)


class BatchStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    documents: list[str] = Field(min_length=1, max_length=20)


@router.post("/batches", status_code=202)
async def upload_batch(
    file: Annotated[UploadFile, File()], selected_types: Annotated[str | None, Form()] = None
) -> dict:
    batches.enabled()
    labels = await run_blocking(requested_types, selected_types)
    try:
        staged = await stage_upload(file, limits=replace(upload_limits(), max_upload_bytes=20 * 1024**2))
    except UploadTooLargeError:
        code = "file_too_large"
        raise ApiError(code, "ZIP больше 20 МиБ.", 413) from None
    try:
        return await guarded(
            batches.create, await run_blocking(read_staged, staged), file.filename or "batch.zip", labels
        )
    finally:
        await run_blocking(cleanup, staged)


@router.get("/batches")
async def batch_list() -> dict:
    return await guarded(batches.recent)


@router.get("/batches/{batch_id}")
async def batch_state(batch_id: str) -> dict:
    return await guarded(batches.state, batch_id)


@router.post("/batches/{batch_id}/start", status_code=202)
async def batch_start(batch_id: str, request: BatchStart) -> dict:
    return await guarded(batches.start, batch_id, request.documents)


@router.get("/batches/{batch_id}/result")
async def batch_result(batch_id: str) -> Response:
    value = await guarded(batches.export, batch_id)
    return Response(
        value,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="documents.zip"', "Cache-Control": "no-store"},
    )


@router.delete("/batches/{batch_id}")
async def delete_batch(batch_id: str) -> dict:
    return await guarded(batches.delete, batch_id)
