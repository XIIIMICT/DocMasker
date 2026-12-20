"""Authenticated PDF review, conversion, export and pixel recovery."""

import hashlib
import json
import re
import zipfile
from collections.abc import Callable, Coroutine, Iterator
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, File, Form, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field
from starlette.types import Message

from src.auth.identity import UserIdentity, require_authenticated_user
from src.errors import ApiError, error_responses
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.models import JobKind  # noqa: TC001 - explicit workflow kind contract
from src.jobs.repository import JobNotFoundError, JobQueueFullError
from src.jobs.routing import enqueue_from_path
from src.masking.docx_validation import DocxLimits, upload_limits
from src.masking.executor import run_blocking
from src.masking.profiles import requested_snapshot
from src.office.service import display_name
from src.processing_profiles import Profile
from src.processing_profiles import load as load_security
from src.processing_profiles import require as require_security
from src.uploads import UploadTooLargeError, cleanup, stage_upload

from .client import available
from .limits import MAX_ARTIFACT_BYTES, MAX_PAGES, MAX_UPLOAD_BYTES, PdfReviewError
from .requests import package, read_review, result_path


class PdfRoute(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def bounded(request: Request) -> Response:
            if not (
                (request.method == "POST" and request.url.path.endswith("/actions"))
                or (request.method == "PUT" and request.url.path.endswith("/draft"))
            ):
                return await handler(request)
            body = bytearray()
            async for chunk in request.stream():
                if len(body) + len(chunk) > 4 * 1024**2 + 8192:
                    msg = "pdf_edit_limit"
                    raise ApiError(msg, "Слишком много данных проверки PDF.", 413)
                body.extend(chunk)
            sent = False

            async def replay() -> Message:
                nonlocal sent
                if sent:
                    return {"type": "http.disconnect"}
                sent = True
                return {"type": "http.request", "body": bytes(body), "more_body": False}

            return await handler(Request(request.scope, replay))

        return bounded


router = APIRouter(prefix="/pdf", tags=["pdf"], responses=error_responses(401, 403, 422), route_class=PdfRoute)
KINDS = {"review_pdf", "review_pdf_docx", "apply_pdf", "restore_pdf"}
_PAGE = re.compile(r"page-([0-9]{4})\.png\Z")
_MESSAGES = {
    "pdf_runner_unavailable": "Обработчик PDF сейчас недоступен.",
    "pdf_page_limit": "В PDF превышено допустимое число страниц.",
    "pdf_pixel_limit": "Страница PDF слишком велика для обработки.",
    "pdf_stale_review": "Документ или проверка изменились. Начните анализ заново.",
    "pdf_page_unreviewed": "Проверьте и подтвердите каждую страницу.",
    "pdf_unresolved": "Примите или отклоните все найденные области.",
    "pdf_runtime_mismatch": "Версия обработчика изменилась. Начните анализ заново.",
    "pdf_invalid_keys": "Неверные ключи восстановления PDF.",
    "pdf_keys_mismatch": "Ключи не соответствуют этому PDF.",
}


class Accepted(BaseModel):
    job_id: str
    status_url: str


class PdfStatus(BaseModel):
    job_id: str
    kind: str
    status: str
    phase: str
    progress: int
    error_code: str | None
    error_detail: str | None
    review: dict[str, Any] | None = None
    processing_profile: Profile = "basic"


class PdfAction(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    action: Literal[
        "mask_export",
        "mask_rotate",
        "convert_docx",
        "convert_xlsx",
        "convert_rotate",
        "convert_spelling",
        "convert_reocr",
    ]
    request: dict[str, Any] = Field(default_factory=dict)
    reversible: bool = False
    draft_revision: int | None = Field(default=None, ge=0)


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    revision: int = Field(ge=0)
    draft: dict[str, Any]


class DraftStatus(BaseModel):
    revision: int
    draft: dict[str, Any] | None


def _unavailable() -> ApiError:
    return ApiError("pdf_runner_unavailable", "Обработчик PDF сейчас недоступен.", 503)


def _runtime(profile: Profile = "basic") -> str:
    policy = require_security(profile, "pdf")
    value = available(policy.socket("pdf"))
    if not value:
        raise _unavailable()
    return value


def _accept(
    owner: str,
    kind: JobKind,
    *,
    parent: str | None = None,
    root: str | None = None,
    filename: str = "",
    processing_profile: Profile = "basic",
    **arguments: Any,  # noqa: ANN401 - package accepts heterogeneous, validated options
) -> Accepted:
    try:
        with package(**arguments) as (source, digest):
            policy = {
                "pdf_action": arguments["action"],
                "pdf_parent": parent,
                "pdf_root": root,
                "pdf_reversible": arguments.get("reversible") is True,
                "processing_profile": processing_profile,
            }
            job = enqueue_from_path(
                kind,
                input_path=source,
                input_digest=digest,
                owner_sub=owner,
                filename=display_name(filename),
                job_policy=policy,
                processing_lane=load_security(processing_profile).lane,
            )
    except JobQueueFullError as error:
        msg = "queue_full"
        raise ApiError(msg, "Очередь заданий переполнена. Повторите позже.", 429) from error
    except PdfReviewError as error:
        raise ApiError(error.code, _MESSAGES.get(error.code, "Не удалось подготовить PDF."), 422) from error
    return Accepted(job_id=job.job_id, status_url=f"/api/pdf/jobs/{job.job_id}")


def _start(owner: str, source: Path, mode: str, profile: Any, filename: str, processing_profile: Profile) -> Accepted:  # noqa: ANN401 - validated Pydantic snapshot
    with source.open("rb") as stream:
        if not stream.read(8).startswith(b"%PDF-"):
            msg = "invalid_pdf"
            raise ApiError(msg, "Выберите корректный файл PDF.", 422)
    runtime = _runtime(processing_profile)
    return _accept(
        owner,
        "review_pdf" if mode == "mask" else "review_pdf_docx",
        action="mask_analyze" if mode == "mask" else "convert_analyze",
        runtime=runtime,
        source=source,
        profile=profile.model_dump() if profile is not None else None,
        filename=filename,
        processing_profile=processing_profile,
    )


@router.get("/features")
async def features() -> dict[str, bool]:
    from src.processing_profiles import available as security_available  # noqa: PLC0415

    def collect() -> dict[str, bool]:
        return {name: security_available(name, "pdf") for name in ("basic", "enhanced", "strict")}

    levels = await run_blocking(collect)
    return {"mask": levels["basic"], "convert": levels["basic"], **levels}


@router.post("/reviews", response_model=Accepted, status_code=202, responses=error_responses(413, 429, 503))
async def create_review(
    file: Annotated[UploadFile, File()],
    identity: Annotated[UserIdentity, Depends(require_authenticated_user)],
    mode: Annotated[Literal["mask", "convert"], Form()] = "mask",
    profile_snapshot: Annotated[str | None, Form()] = None,
    processing_profile: Annotated[Profile, Form()] = "basic",
) -> Accepted:
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        msg = "invalid_extension"
        raise ApiError(msg, "Выберите файл PDF.", 422)
    profile = await run_blocking(requested_snapshot, profile_snapshot, "pdf") if mode == "mask" else None
    if mode == "mask" and profile is None:
        msg = "invalid_profile"
        raise ApiError(msg, "Выберите профиль маскировки.", 422)
    limits = upload_limits()
    try:
        staged = await stage_upload(
            file,
            limits=DocxLimits(
                max_upload_bytes=min(MAX_UPLOAD_BYTES, limits.max_upload_bytes),
                max_uncompressed_bytes=MAX_ARTIFACT_BYTES,
            ),
        )
    except UploadTooLargeError as error:
        msg = "upload_too_large"
        raise ApiError(msg, "Размер PDF превышает допустимый.", 413) from error
    try:
        return await run_blocking(
            _start, identity.sub, staged.path, mode, profile, file.filename or "", processing_profile
        )
    finally:
        await run_blocking(cleanup, staged)


def _status(owner: str, identifier: str) -> PdfStatus:
    try:
        job = job_repository().get(identifier, owner_sub=owner)
        if job.kind not in KINDS:
            raise JobNotFoundError(identifier)  # noqa: TRY301
        review = None
        if job.status == "succeeded" and job.kind in {"review_pdf", "review_pdf_docx"}:
            _, path = result_path(owner, identifier, {job.kind})
            try:
                review = read_review(path)
            except PdfReviewError:
                # Export jobs of this kind contain a file, not review metadata.
                review = None
        return PdfStatus(
            job_id=job.id,
            kind=job.kind,
            status=job.status,
            phase=job.phase,
            progress=job.progress,
            error_code=job.error_code,
            error_detail=_MESSAGES.get(job.error_code, "Не удалось обработать PDF.") if job.error_code else None,
            review=review,
            processing_profile=load_security((job.processing_policy or {}).get("processing_profile", "basic")).profile,
        )
    except JobNotFoundError as error:
        msg = "job_not_found"
        raise ApiError(msg, "Задание не найдено.", 404) from error


@router.get("/jobs/{identifier}", response_model=PdfStatus, responses=error_responses(404))
async def job_status(
    identifier: str, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> PdfStatus:
    return await run_blocking(_status, identity.sub, identifier)


def _action(owner: str, identifier: str, action: PdfAction) -> Accepted:
    kinds = {"review_pdf"} if action.action.startswith("mask_") else {"review_pdf_docx"}
    try:
        parent_job, previous = result_path(owner, identifier, kinds)
        review = read_review(previous)
    except JobNotFoundError as error:
        msg = "job_not_found"
        raise ApiError(msg, "Документ не найден.", 404) from error
    except PdfReviewError as error:
        raise ApiError(error.code, "Не удалось открыть проверку PDF.", 409) from error
    if action.action in {"mask_export", "convert_docx", "convert_xlsx"}:
        from .drafts import get as get_draft  # noqa: PLC0415

        saved = get_draft(owner, identifier)
        draft = saved["draft"]
        if draft is None or action.draft_revision != saved["revision"]:
            msg = "pdf_draft_conflict"
            raise ApiError(msg, "Исправления изменились. Сохраните проверку и повторите операцию.", 409)
        checked = draft["checked"]
        checked_pages = [page["page"] for page in review["pages"] if checked.get(str(page["page"])) is True]
        if action.action == "mask_export":
            expected = {
                "analysis_id": review["analysis_id"],
                "source_sha256": review["source_sha256"],
                "selected_types": review["selected_types"],
                "manual_reviewed": checked_pages,
                "decisions": draft["decisions"],
            }
            if action.reversible != draft["reversible"]:
                msg = "pdf_draft_conflict"
                raise ApiError(msg, "Настройки восстановления изменились. Сохраните проверку.", 409)
        else:
            expected = {
                "analysis_id": review["analysis_id"],
                "source_sha256": review["source_sha256"],
                "pages": [{**page, "checked": checked.get(str(page["page"])) is True} for page in draft["pages"]],
            }
        if action.request != expected:
            msg = "pdf_draft_conflict"
            raise ApiError(msg, "Исправления изменились. Сохраните проверку и повторите операцию.", 409)
    security = load_security((parent_job.processing_policy or {}).get("processing_profile", "basic"))
    runtime = _runtime(security.profile)
    if review.get("runtime_digest") != runtime:
        msg = "pdf_runtime_mismatch"
        raise ApiError(msg, _MESSAGES["pdf_runtime_mismatch"], 409)
    rotation = action.request if action.action == "mask_rotate" else None
    return _accept(
        owner,
        "review_pdf"
        if action.action == "mask_rotate"
        else "apply_pdf"
        if action.action == "mask_export"
        else "review_pdf_docx",
        action=action.action,
        runtime=runtime,
        previous=previous,
        request=None if rotation else action.request,
        reversible=action.reversible,
        rotation=rotation,
        parent=parent_job.id,
        root=(parent_job.processing_policy or {}).get("pdf_root") or parent_job.id,
        processing_profile=security.profile,
    )


@router.post(
    "/jobs/{identifier}/actions",
    response_model=Accepted,
    status_code=202,
    responses=error_responses(404, 409, 429, 503),
)
async def create_action(
    identifier: str, body: PdfAction, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> Accepted:
    return await run_blocking(_action, identity.sub, identifier, body)


def _retry(owner: str, identifier: str) -> Accepted:
    try:
        job = job_repository().get(identifier, owner_sub=owner)
        if job.kind not in KINDS or job.status != "failed" or not isinstance(job.processing_policy, dict):
            raise JobNotFoundError(identifier)  # noqa: TRY301
        security = load_security(job.processing_policy.get("processing_profile", "basic"))
        runtime = _runtime(security.profile)
        source = artifact_store().path_for(job.id, "input")
        with zipfile.ZipFile(source) as archive:
            info = archive.getinfo("options.json")
            if info.file_size > 65536:
                raise ValueError  # noqa: TRY301
            options = json.loads(archive.read(info))
        if options.get("runtime_digest") != runtime:
            msg = "pdf_runtime_mismatch"
            raise ApiError(msg, _MESSAGES["pdf_runtime_mismatch"], 409)
        with source.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        name = (
            artifact_store().read(job.id, "name").decode("utf-8")
            if artifact_store().size(job.id, "name") <= 2048
            else ""
        )
        accepted = enqueue_from_path(
            job.kind,
            input_path=source,
            input_digest=digest,
            filename=name,
            owner_sub=owner,
            job_policy=job.processing_policy,
            processing_lane=security.lane,
        )
        return Accepted(job_id=accepted.job_id, status_url=f"/api/pdf/jobs/{accepted.job_id}")
    except JobQueueFullError as error:
        msg = "queue_full"
        raise ApiError(msg, "Очередь заданий переполнена. Повторите позже.", 429) from error
    except JobNotFoundError, OSError, ValueError, zipfile.BadZipFile, KeyError:
        msg = "job_not_found"
        raise ApiError(msg, "Задание недоступно для повтора.", 404) from None


@router.post(
    "/jobs/{identifier}/retry", response_model=Accepted, status_code=202, responses=error_responses(404, 409, 429, 503)
)
async def retry_pdf(
    identifier: str, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> Accepted:
    return await run_blocking(_retry, identity.sub, identifier)


@router.get("/jobs/{identifier}/draft", response_model=DraftStatus, responses=error_responses(404, 409))
async def read_draft(
    identifier: str, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> dict[str, Any]:
    from .drafts import get  # noqa: PLC0415

    return await run_blocking(get, identity.sub, identifier)


@router.put("/jobs/{identifier}/draft", response_model=DraftStatus, responses=error_responses(404, 409, 413))
async def save_draft(
    identifier: str, body: DraftRequest, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> dict[str, Any]:
    from .drafts import save  # noqa: PLC0415

    return await run_blocking(save, identity.sub, identifier, body.revision, body.draft)


def _file(owner: str, identifier: str, name: str) -> tuple[Path, str, str]:
    page = _PAGE.fullmatch(name)
    kinds = {
        "masked.pdf": {"apply_pdf"},
        "keys.yaml": {"apply_pdf"},
        "restored.pdf": {"restore_pdf"},
        "recognized.docx": {"review_pdf_docx"},
        "recognized.xlsx": {"review_pdf_docx"},
        "handoff.json": {"review_pdf_docx"},
        "helper.json": {"review_pdf_docx"},
    }
    allowed = (
        {"review_pdf", "review_pdf_docx"} if page and 1 <= int(page.group(1)) <= MAX_PAGES else kinds.get(name, set())
    )
    try:
        _, path = result_path(owner, identifier, allowed)
        with zipfile.ZipFile(path) as archive:
            info = archive.getinfo(name)
            if info.is_dir() or info.file_size > MAX_ARTIFACT_BYTES:
                raise JobNotFoundError(identifier)  # noqa: TRY301
    except (JobNotFoundError, zipfile.BadZipFile, KeyError, OSError) as error:
        msg = "job_not_found"
        raise ApiError(msg, "Файл не найден.", 404) from error
    mime = (
        "image/png"
        if page
        else "application/yaml"
        if name.endswith(".yaml")
        else "application/json"
        if name.endswith(".json")
        else "application/pdf"
        if name.endswith(".pdf")
        else "application/octet-stream"
    )
    return path, name, mime


def _stream(path: Path, name: str) -> Iterator[bytes]:
    with zipfile.ZipFile(path) as archive, archive.open(name) as stream:
        while chunk := stream.read(256 * 1024):
            yield chunk


@router.get("/jobs/{identifier}/files/{name}", response_class=Response, responses=error_responses(404))
async def file_result(
    identifier: str, name: str, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> Response:
    path, entry, mime = await run_blocking(_file, identity.sub, identifier, name)
    return StreamingResponse(
        _stream(path, entry),
        media_type=mime,
        headers={"Content-Disposition": f'inline; filename="{entry}"', "Cache-Control": "no-store"},
    )


@router.post("/recover", response_model=Accepted, status_code=202, responses=error_responses(413, 429, 503))
async def recover_pdf(
    file: Annotated[UploadFile, File()],
    keys: Annotated[UploadFile, File()],
    identity: Annotated[UserIdentity, Depends(require_authenticated_user)],
    processing_profile: Annotated[Profile, Form()] = "basic",
) -> Accepted:
    try:
        document = await stage_upload(
            file, limits=DocxLimits(max_upload_bytes=MAX_ARTIFACT_BYTES, max_uncompressed_bytes=MAX_ARTIFACT_BYTES)
        )
        try:
            capsule = await stage_upload(
                keys, limits=DocxLimits(max_upload_bytes=16 * 1024**2, max_uncompressed_bytes=16 * 1024**2)
            )
        except Exception:
            await run_blocking(cleanup, document)
            raise
    except UploadTooLargeError as error:
        msg = "upload_too_large"
        raise ApiError(msg, "Файл или ключи превышают допустимый размер.", 413) from error
    try:
        runtime = await run_blocking(_runtime, processing_profile)
        return await run_blocking(
            _accept,
            identity.sub,
            "restore_pdf",
            action="restore",
            runtime=runtime,
            source=document.path,
            keys=capsule.path,
            filename=file.filename or "",
            processing_profile=processing_profile,
        )
    finally:
        await run_blocking(cleanup, document)
        await run_blocking(cleanup, capsule)
