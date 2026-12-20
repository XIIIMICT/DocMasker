"""Authenticated endpoints for a single Office review."""

from __future__ import annotations

from collections.abc import Callable, Coroutine
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, File, Form, Request, Response, UploadFile, status
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field
from starlette.types import Message

from src.auth.identity import UserIdentity, require_authenticated_user
from src.errors import ApiError, error_responses
from src.jobs.repository import JobQueueFullError
from src.masking.docx_validation import DocxLimits, upload_limits
from src.masking.executor import run_blocking
from src.masking.profiles import requested_snapshot
from src.office import batch, service
from src.office.limits import MAX_DECISION_BODY
from src.office.recovery import MAX_KEYS, RecoveryError, restore_original
from src.office.repository import OfficeConflictError, OfficeNotFoundError
from src.office.rtf_wire import MAX_INPUT as MAX_RTF_INPUT
from src.uploads import UploadTooLargeError, cleanup, read_staged, stage_upload


class OfficeRoute(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def bounded(request: Request) -> Response:
            if request.method != "PATCH":
                return await handler(request)
            body = bytearray()
            async for chunk in request.stream():
                if len(body) + len(chunk) > MAX_DECISION_BODY:
                    code = "decisions_too_large"
                    raise ApiError(code, "Слишком много решений.", status.HTTP_413_CONTENT_TOO_LARGE)
                body.extend(chunk)
            sent = False

            async def receive() -> Message:
                nonlocal sent
                if sent:
                    return {"type": "http.disconnect"}
                sent = True
                return {"type": "http.request", "body": bytes(body), "more_body": False}

            return await handler(Request(request.scope, receive))

        return bounded


router = APIRouter(prefix="/office", tags=["office"], responses=error_responses(401, 403, 422), route_class=OfficeRoute)


class ReviewState(BaseModel):
    id: str
    kind: Literal["docx", "rtf", "xlsx", "xlsm"]
    state: str
    revision: int
    expires_at: str | None
    error_code: str | None
    error_detail: str | None
    review: dict[str, Any] | None
    decisions: list[dict[str, Any]]
    processing: dict[str, Any] | None
    profile_snapshot: dict[str, Any]


class DecisionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    revision: int = Field(ge=1)
    decisions: list[dict[str, Any]] = Field(max_length=10000)


class ConfirmRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    revision: int = Field(ge=1)
    allow_no_matches: bool = False


class BatchItem(BaseModel):
    index: int
    name: str
    kind: Literal["docx", "rtf", "xlsx", "xlsm"] | None
    status: Literal["accepted", "skipped", "error"]
    id: str | None
    detail: str | None


class BatchAccepted(BaseModel):
    items: list[BatchItem]


def _safe_call[**P, T](function: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    try:
        return function(*args, **kwargs)
    except OfficeNotFoundError as error:
        msg = "office_not_found"
        raise ApiError(msg, "Документ не найден.", status.HTTP_404_NOT_FOUND) from error
    except OfficeConflictError as error:
        msg = "office_conflict"
        raise ApiError(msg, "Документ или решения изменились. Обновите страницу.", status.HTTP_409_CONFLICT) from error
    except JobQueueFullError as error:
        msg = "queue_full"
        raise ApiError(
            msg, "Очередь заданий переполнена. Повторите позже.", status.HTTP_429_TOO_MANY_REQUESTS
        ) from error
    except RecoveryError as error:
        msg = "invalid_pair"
        raise ApiError(
            msg, "Документ и ключи не образуют корректную пару.", status.HTTP_422_UNPROCESSABLE_CONTENT
        ) from error


def _kind(filename: str | None) -> str:
    extension = filename.rpartition(".")[2].lower() if filename else ""
    if extension not in {"docx", "xlsx", "xlsm", "rtf"}:
        msg = "invalid_extension"
        raise ApiError(msg, "Выберите файл DOCX, RTF, XLSX или XLSM.", status.HTTP_422_UNPROCESSABLE_CONTENT)
    return extension


@router.get("/features", responses=error_responses(401, 403, 422))
async def features() -> dict[str, bool]:
    from src.office.rtf_client import rtf_available  # noqa: PLC0415 - RTF is optional

    return {"docx": True, "xlsx": True, "xlsm": True, "rtf": await run_blocking(rtf_available)}


@router.post(
    "/documents", response_model=ReviewState, status_code=202, responses=error_responses(404, 409, 413, 422, 429, 503)
)
async def create_document(
    file: Annotated[UploadFile, File()],
    profile_snapshot: Annotated[str, Form()],
    identity: Annotated[UserIdentity, Depends(require_authenticated_user)],
) -> dict[str, Any]:
    kind = _kind(file.filename)
    selection = await run_blocking(requested_snapshot, profile_snapshot, "xlsx" if kind in {"xlsx", "xlsm"} else "docx")
    try:
        limits = upload_limits()
        if kind == "rtf":
            limits = DocxLimits(
                max_upload_bytes=min(limits.max_upload_bytes, MAX_RTF_INPUT),
                max_uncompressed_bytes=limits.max_uncompressed_bytes,
            )
        staged = await stage_upload(file, limits=limits)
    except UploadTooLargeError as error:
        msg = "upload_too_large"
        raise ApiError(msg, "Размер файла превышает допустимый.", status.HTTP_413_CONTENT_TOO_LARGE) from error
    try:
        source = await run_blocking(read_staged, staged)
        return await run_blocking(_safe_call, service.create, identity.sub, kind, source, selection, file.filename)
    finally:
        await run_blocking(cleanup, staged)


@router.post("/batches", response_model=BatchAccepted, status_code=202, responses=error_responses(413, 422))
async def create_batch(
    file: Annotated[UploadFile, File()],
    profile_snapshot: Annotated[str, Form()],
    identity: Annotated[UserIdentity, Depends(require_authenticated_user)],
) -> dict[str, Any]:
    if not file.filename or not file.filename.lower().endswith(".zip"):
        code = "invalid_extension"
        raise ApiError(code, "Выберите ZIP-архив с документами.", 422)
    selection = await run_blocking(requested_snapshot, profile_snapshot, "docx")
    if selection is None:
        code = "invalid_profile"
        raise ApiError(code, "Выберите профиль маскировки.", 422)
    try:
        configured_limits = upload_limits()
        staged = await stage_upload(
            file,
            limits=DocxLimits(
                max_upload_bytes=min(batch.MAX_ARCHIVE, configured_limits.max_upload_bytes),
                max_uncompressed_bytes=batch.MAX_EXPANDED,
            ),
        )
    except UploadTooLargeError as error:
        code = "upload_too_large"
        raise ApiError(code, "Размер ZIP превышает допустимый.", 413) from error
    try:
        return {"items": await run_blocking(batch.create, identity.sub, staged.path, selection)}
    finally:
        await run_blocking(cleanup, staged)


@router.get("/documents/{identifier}", response_model=ReviewState, responses=error_responses(404, 409))
async def document(
    identifier: str, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> dict[str, Any]:
    return await run_blocking(_safe_call, service.state, identity.sub, identifier)


@router.patch("/documents/{identifier}", response_model=ReviewState, responses=error_responses(404, 409, 413, 422))
async def edit_document(
    identifier: str, body: DecisionRequest, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> dict[str, Any]:
    return await run_blocking(_safe_call, service.edit, identity.sub, identifier, body.revision, body.decisions)


@router.post(
    "/documents/{identifier}/confirm",
    response_model=ReviewState,
    status_code=202,
    responses=error_responses(404, 409, 422, 429),
)
async def confirm_document(
    identifier: str, body: ConfirmRequest, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> dict[str, Any]:
    await run_blocking(
        _safe_call,
        service.launch,
        identity.sub,
        identifier,
        body.revision,
        "confirm",
        allow_no_matches=body.allow_no_matches,
    )
    return await run_blocking(_safe_call, service.state, identity.sub, identifier)


def _retry_review(owner: str, identifier: str) -> dict[str, Any]:
    row = service.reconcile(owner, identifier)
    if row["state"] != "error" or row["normalized_sha256"]:
        raise OfficeConflictError
    service.launch(owner, identifier, row["revision"], "review")
    return service.state(owner, identifier)


@router.post(
    "/documents/{identifier}/retry",
    response_model=ReviewState,
    status_code=202,
    responses=error_responses(404, 409, 422, 429),
)
async def retry_document(
    identifier: str, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> dict[str, Any]:
    return await run_blocking(_safe_call, _retry_review, identity.sub, identifier)


@router.delete("/documents/{identifier}", status_code=204, responses=error_responses(404, 422))
async def delete_document(
    identifier: str, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> Response:
    await run_blocking(_safe_call, service.delete, identity.sub, identifier)
    return Response(status_code=204)


@router.get("/documents/{identifier}/artifacts/{kind}", response_class=Response, responses=error_responses(404, 409))
async def download_artifact(
    identifier: str,
    kind: Literal["result", "keys"],
    identity: Annotated[UserIdentity, Depends(require_authenticated_user)],
) -> Response:
    content, extension = await run_blocking(_safe_call, service.artifact, identity.sub, identifier, kind)
    name = f"document.{extension}" if kind == "result" else "keys.yaml"
    mime = "application/yaml" if kind == "keys" else "application/octet-stream"
    return Response(content, media_type=mime, headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.post("/recover", response_class=Response, responses=error_responses(413, 422))
async def recover(file: Annotated[UploadFile, File()], keys: Annotated[UploadFile, File()]) -> Response:
    try:
        document = await stage_upload(file)
        try:
            capsule = await stage_upload(
                keys, limits=DocxLimits(max_upload_bytes=MAX_KEYS, max_uncompressed_bytes=MAX_KEYS)
            )
        except Exception:
            await run_blocking(cleanup, document)
            raise
    except UploadTooLargeError as error:
        msg = "upload_too_large"
        raise ApiError(msg, "Файл или ключи превышают допустимый размер.", status.HTTP_413_CONTENT_TOO_LARGE) from error
    try:
        result, encoded_keys = await run_blocking(read_staged, document), await run_blocking(read_staged, capsule)
        original, kind = await run_blocking(_safe_call, restore_original, result, encoded_keys)
        return Response(
            original,
            media_type="application/octet-stream",
            headers={"Content-Disposition": f'attachment; filename="original.{kind}"'},
        )
    finally:
        await run_blocking(cleanup, document)
        await run_blocking(cleanup, capsule)
