"""Private durable scanned-PDF review endpoints; same-origin proxy only."""

import hashlib
import json
import zipfile
from contextlib import suppress
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, File, Form, Request, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field

from src.auth.context import owner_id
from src.config import get_settings
from src.errors import ApiError
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.models import Job
from src.jobs.repository import JobNotFoundError, JobQueueFullError
from src.jobs.routing import enqueue_from_path
from src.jobs.schemas import JobAccepted
from src.jobs.storage import ArtifactError
from src.masking.docx_validation import DocxLimits
from src.masking.executor import run_blocking, run_cpu
from src.masking.profiles import parse_snapshot
from src.private_workspace import private_workspace
from src.processing_profiles import ProcessingPolicy, Profile, bind, load
from src.uploads import UploadTooLargeError, cleanup, stage_upload

from .entities import type_catalogue, validate_types
from .isolated import run
from .limits import MAX_ARTIFACT_BYTES, MAX_UPLOAD_BYTES, PIPELINE_VERSION, PdfReviewError
from .runtime import digest as runtime_digest

router = APIRouter(tags=["pdf-review"])
_MESSAGES = {
    "pdf_invalid_keys": "Ключи PDF повреждены или не поддерживаются. Загрузите отдельный YAML от обратимого PDF.",
    "pdf_keys_mismatch": "Ключи не подходят к этому PDF: файл изменён или выбран другой документ.",
    "pdf_recovery_limit": "Превышен лимит обратимого PDF: до 160 млн пикселей страниц, 2 млн пикселей масок, 1000 областей и 16 МиБ ключей. Уменьшите документ или области.",
    "pdf_strict_unavailable": "Одноразовый обработчик PDF недоступен. Повторите позже.",
    "pdf_busy": "Обработка PDF уже выполняется. Повторите позже.",
    "pdf_page_limit": "Допускается от 1 до 40 страниц PDF без пароля.",
    "pdf_pixel_limit": "Страница превышает 10 миллионов пикселей при 200 DPI.",
    "pdf_stale_review": "Источник или предпросмотр изменился. Запустите анализ заново.",
    "pdf_unresolved": "Примите или отклоните все предложения перед выгрузкой.",
    "pdf_page_unreviewed": "Завершите ручную проверку всех непроверенных страниц.",
    "pdf_invalid_region": "Некорректная область маски. Выделите её внутри страницы.",
    "pdf_region_conflict": "Области пересекаются. Объедините их в общую маску или уточните границы.",
    "pdf_memory_limit": "Превышен лимит памяти обработки PDF.",
    "pdf_time_limit": "Превышено время обработки PDF (15 минут).",
    "pdf_processing_failed": "Не удалось обработать PDF. Проверьте файл и повторите загрузку.",
    "pdf_runtime_mismatch": "Конфигурации OCR сервера и обработчика различаются. Сообщите администратору.",
}


def _error(error: PdfReviewError) -> ApiError:
    return ApiError(
        error.code,
        _MESSAGES.get(error.code, "Не удалось проверить PDF. Повторите анализ."),
        429 if error.code == "pdf_busy" else 422,
    )


def _entries(job_id: str, name: str | None = None) -> bytes | dict[str, bytes]:
    try:
        job = job_repository().get(job_id)
        if job.kind != "review_pdf" or not job.has_result:
            msg = "pdf_stale_review"
            raise PdfReviewError(msg)
        path = artifact_store().path_for(job_id, "result")
        with zipfile.ZipFile(path) as archive:
            infos = archive.infolist()
            if sum(i.file_size for i in infos) > MAX_ARTIFACT_BYTES or len(infos) > 41:
                msg = "pdf_artifact_limit"
                raise PdfReviewError(msg)
            if name:
                return archive.read(name)
            return {
                i.filename: archive.read(i)
                for i in infos
                if i.filename == "review.json"
                or (i.filename.startswith("page-") and i.filename.endswith(".png") and "/" not in i.filename)
            }
    except (JobNotFoundError, FileNotFoundError, KeyError, ValueError, zipfile.BadZipFile) as error:
        if isinstance(error, PdfReviewError):
            raise _error(error) from error
        msg = "pdf_unavailable"
        raise ApiError(msg, "Предпросмотр недоступен. Загрузите файл заново.", 404) from error


def _require_runner(strict: bool) -> None:
    if type(strict) is not bool or (strict and not get_settings().strict_pdf_socket):
        code = "pdf_strict_unavailable"
        raise ApiError(code, "Одноразовый обработчик PDF недоступен.", 503)


def _submit(
    path: Path,
    digest: str,
    include: bool,
    labels: tuple[str, ...] | None = None,
    profile: dict | None = None,
    strict: bool = False,
    policy: ProcessingPolicy | None = None,
    *,
    filename: str = "",
) -> JobAccepted:
    with path.open("rb") as stream:
        if stream.read(5) != b"%PDF-":
            msg = "invalid_pdf"
            raise ApiError(msg, "Загрузите файл PDF.", 415)
    try:
        return enqueue_from_path(
            "review_pdf",
            input_path=path,
            input_digest=digest,
            filename=filename,
            keys_bytes=json.dumps(
                {
                    **({"strict": True} if strict else {}),
                    "include_amounts": include,
                    "pipeline_version": PIPELINE_VERSION,
                    "runtime_digest": runtime_digest(),
                    "selected_types": labels,
                    **({"profile_snapshot": profile} if profile is not None else {}),
                }
            ).encode(),
            policy=policy,
        )
    except JobQueueFullError as error:
        msg = "queue_full"
        raise ApiError(msg, "Очередь заполнена. Повторите позже.", 429) from error


def _queued_reviews() -> list[dict]:
    store = artifact_store()
    repo = job_repository()
    result: dict[str, dict] = {}
    heads: dict[str, str] = {}

    def row(job: Job, filename: str) -> dict:
        profile = load(job.processing_policy).profile if job.processing_policy is not None else "basic"
        return {
            "id": job.id,
            "filename": filename,
            "status": job.status,
            "phase": job.phase,
            "progress": job.progress,
            "error_code": job.error_code,
            "expires_at": job.expires_at,
            "profile": profile,
        }

    for job in repo.pdf_reviews():
        try:
            filename = store.read(job.id, "name").decode("utf-8")
            if not filename and job.has_result:
                root_id = json.loads(store.read(job.id, "keys")).get("rotation_root")
                if isinstance(root_id, str):
                    heads.setdefault(root_id, job.id)
        except (ValueError, AttributeError):
            continue
        if filename:
            result[job.id] = row(job, filename)
    for root_id, head_id in heads.items():
        if root_id not in result:
            try:
                root = repo.get(root_id)
                filename = store.read(root_id, "name").decode("utf-8")
            except (ArtifactError, JobNotFoundError):
                continue
            if filename and root.kind == "review_pdf" and root.has_result:
                result[root_id] = row(root, filename)
        if root_id in result and result[root_id]["status"] == "succeeded":
            result[root_id]["review_job_id"] = head_id
    return list(result.values())


@router.get("/review-pdf")
async def queued_reviews() -> Response:
    if owner_id() is None:
        code = "authentication_required"
        raise ApiError(code, "Войдите в приложение.", 401)
    items = await run_blocking(_queued_reviews)
    return Response(
        json.dumps({"documents": items}),
        media_type="application/json",
        headers={"Cache-Control": "no-store"},
    )


@router.post("/review-pdf", status_code=202)
async def review_pdf(
    file: Annotated[UploadFile, File()],
    include_amounts: Annotated[bool, Form()] = False,
    selected_types: Annotated[str | None, Form()] = None,
    strict: Annotated[bool, Form()] = False,
    profile_snapshot: Annotated[str | None, Form()] = None,
    processing_profile: Annotated[Profile | None, Form()] = None,
    operator_queue: Annotated[bool, Form()] = False,
) -> JobAccepted:
    if strict and processing_profile not in (None, "strict"):
        code = "invalid_processing_profile"
        raise ApiError(code, "Укажите один профиль ИБ для PDF.", 422)
    if operator_queue and (owner_id() is None or processing_profile is None):
        code = "invalid_processing_profile"
        raise ApiError(code, "Войдите в приложение и выберите профиль ИБ.", 422)
    desired = processing_profile or ("strict" if strict else None)
    policy = bind(desired, "pdf", get_settings()) if desired else None
    try:
        _require_runner(strict)
        labels = await run_blocking(validate_types, json.loads(selected_types)) if selected_types is not None else None
        profile = await run_blocking(parse_snapshot, profile_snapshot, "pdf", labels)
    except (ValueError, TypeError) as error:
        msg = "pdf_invalid_types"
        raise ApiError(msg, "Выберите хотя бы один поддерживаемый тип данных.", 422) from error
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        msg = "invalid_extension"
        raise ApiError(msg, "Файл должен иметь расширение .pdf.", 415)
    try:
        staged = await stage_upload(file, limits=DocxLimits(MAX_UPLOAD_BYTES, MAX_UPLOAD_BYTES))
    except UploadTooLargeError as error:
        msg = "file_too_large"
        raise ApiError(msg, "PDF больше 25 МБ.", 413) from error
    try:
        return await run_blocking(
            _submit,
            staged.path,
            staged.sha256,
            include_amounts,
            labels,
            profile,
            strict,
            policy,
            filename="".join(
                char for char in file.filename.replace("\\", "/").rsplit("/", 1)[-1] if char.isprintable()
            )[:255]
            or "document.pdf",
        )
    finally:
        await run_blocking(cleanup, staged)


@router.get("/pdf-review-types")
async def review_types() -> dict:
    return await run_blocking(type_catalogue)


@router.get("/pdf-review/{job_id}")
async def metadata(job_id: str) -> Response:
    data = await run_blocking(_entries, job_id, "review.json")
    assert isinstance(data, bytes)  # noqa: S101 - internal overload narrowing
    headers = {"Cache-Control": "no-store"}
    if owner_id() is not None:
        try:
            await run_blocking(_rotation_policy, job_id)
        except ApiError:
            pass
        else:
            headers["X-PDF-Page-Rotation"] = "available"
    return Response(data, media_type="application/json", headers=headers)


@router.get("/pdf-review/{job_id}/pages/{page}")
async def raster(job_id: str, page: int) -> Response:
    if not 1 <= page <= 40:
        msg = "invalid_page"
        raise ApiError(msg, "Страница недоступна.", 404)
    data = await run_blocking(_entries, job_id, f"page-{page:04d}.png")
    assert isinstance(data, bytes)  # noqa: S101 - internal overload narrowing
    return Response(data, media_type="image/png", headers={"Cache-Control": "no-store"})


def _apply(job_id: str, request: dict[str, Any], policy: ProcessingPolicy | None = None) -> bytes:
    entries = _entries(job_id)
    assert isinstance(entries, dict)  # noqa: S101 - internal overload narrowing
    root = artifact_store().path_for(job_id, "result").parent
    with private_workspace(root, ".pdf-export-") as temp:
        folder = Path(temp)
        for name, value in entries.items():
            (folder / name).write_bytes(value)
        (folder / "request.json").write_text(json.dumps(request), encoding="utf-8")
        try:
            run("export", folder, policy=policy)
        except PdfReviewError as error:
            raise _error(error) from error
        return (folder / "masked.pdf").read_bytes()


@router.post("/apply-pdf-review")
async def apply_pdf_review(request: Request) -> Response:
    content = bytearray()
    async for chunk in request.stream():
        content.extend(chunk)
        if len(content) > 2 * 1024**2:
            msg = "request_too_large"
            raise ApiError(msg, "Слишком много областей PDF.", 413)
    try:
        body = json.loads(content)
        if not isinstance(body, dict) or not isinstance(body.get("job_id"), str):
            raise TypeError  # noqa: TRY301 - reject malformed JSON envelope
    except (ValueError, TypeError) as error:
        msg = "invalid_pdf_review"
        raise ApiError(msg, "Некорректные решения PDF.", 422) from error
    mode = body.get("output_mode", "irreversible")
    if mode not in ("irreversible", "reversible"):
        msg_0 = "invalid_pdf_review"
        raise ApiError(msg_0, "Выберите способ сохранения PDF.", 422)
    retain = body.get("retain_result", False)
    if type(retain) is not bool:
        code = "invalid_pdf_review"
        raise ApiError(code, "Некорректный параметр сохранения PDF.", 422)
    policy = await run_blocking(_review_policy, body["job_id"])
    if policy is None:
        _require_runner(body.get("strict", False))
    else:
        body["strict"] = policy.single_use
    if mode == "reversible" or retain:
        body["output_mode"] = mode
        result = await run_blocking(_enqueue_export, body, policy)
        return Response(
            result.model_dump_json(),
            status_code=202,
            media_type="application/json",
            headers={"Cache-Control": "no-store"},
        )
    data = await run_cpu(_apply, body["job_id"], body, policy)
    return Response(
        data,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="masked.pdf"', "Cache-Control": "no-store"},
    )


def _review_policy(job_id: str) -> ProcessingPolicy | None:
    try:
        job = job_repository().get(job_id)
        if job.kind != "review_pdf" or not job.has_result:
            raise JobNotFoundError  # noqa: TRY301 - value-free unavailable artifact
    except JobNotFoundError as error:
        code = "pdf_unavailable"
        raise ApiError(code, "Предпросмотр недоступен. Загрузите файл заново.", 404) from error
    try:
        if job.processing_policy is None:
            options = json.loads(artifact_store().read(job_id, "keys"))
            return bind("strict", "pdf", get_settings()) if options.get("strict") is True else None
        return bind(load(job.processing_policy).profile, "pdf", get_settings())
    except (ValueError, OSError, AttributeError) as error:
        code = "profile_unavailable"
        raise ApiError(code, "Профиль ИБ задания недоступен.", 503) from error


class PageRotation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    page: Annotated[int, Field(ge=1, le=40)]
    angle: Literal[-90, 90, 180]
    analysis_id: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


def _rotation_policy(job_id: str) -> ProcessingPolicy:
    policy = _review_policy(job_id)
    if policy is not None:
        return policy
    if not get_settings().basic_pdf_socket:
        code = "pdf_rotation_unavailable"
        raise ApiError(code, "Изолированный поворот для этого PDF недоступен.", 503)
    return bind("basic", "pdf", get_settings())


def _enqueue_rotation(job_id: str, rotation: PageRotation) -> JobAccepted:
    try:
        job = job_repository().get(job_id)
        if job.kind != "review_pdf" or not job.has_result:
            raise JobNotFoundError(job_id)  # noqa: TRY301 - value-free unavailable artifact
        policy = _rotation_policy(job_id)
        store = artifact_store()
        options = json.loads(store.read(job_id, "keys"))
        root_id = options.get("rotation_root") or job_id
        root = job_repository().get(root_id)
        if root.kind != "review_pdf" or not root.has_result:
            raise JobNotFoundError(root_id)  # noqa: TRY301 - expired original cannot extend processing
        metadata = _entries(job_id, "review.json")
        assert isinstance(metadata, bytes)  # noqa: S101 - internal overload narrowing
        review = json.loads(metadata)
        if review["analysis_id"] != rotation.analysis_id or rotation.page > len(review["pages"]):
            raise _error(PdfReviewError("pdf_stale_review"))
        path = store.path_for(job_id, "result")
        if path.stat().st_size > MAX_ARTIFACT_BYTES:
            raise _error(PdfReviewError("pdf_artifact_limit"))
        with path.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        deadline = min(job.expires_at, root.expires_at)
        return enqueue_from_path(
            "review_pdf",
            input_path=path,
            input_digest=digest,
            keys_bytes=json.dumps(
                {
                    "rotation": rotation.model_dump(),
                    "rotation_root": root_id,
                    "runtime_digest": runtime_digest(),
                    "expires_by": deadline,
                    "strict": policy.single_use,
                }
            ).encode(),
            policy=policy,
            expires_by=deadline,
        )
    except JobQueueFullError as error:
        raise _error(PdfReviewError("pdf_busy")) from error
    except (ArtifactError, JobNotFoundError, FileNotFoundError) as error:
        code = "pdf_unavailable"
        raise ApiError(code, "Предпросмотр недоступен. Загрузите файл заново.", 404) from error


@router.post("/pdf-review/{job_id}/rotate", status_code=202)
async def rotate_page(job_id: str, request: Request) -> JobAccepted:
    if owner_id() is None:
        code = "authentication_required"
        raise ApiError(code, "Войдите в приложение.", 401)
    content = bytearray()
    async for chunk in request.stream():
        if len(content) + len(chunk) > 1024:
            code = "request_too_large"
            raise ApiError(code, "Некорректные параметры поворота PDF.", 413)
        content.extend(chunk)
    try:
        rotation = PageRotation.model_validate_json(content)
    except ValueError as error:
        code = "pdf_invalid_rotation"
        raise ApiError(code, "Некорректные параметры поворота PDF.", 422) from error
    return await run_blocking(_enqueue_rotation, job_id, rotation)


def _enqueue_export(body: dict[str, Any], policy: ProcessingPolicy | None = None) -> JobAccepted:
    try:
        job = job_repository().get(body["job_id"])
        if job.kind != "review_pdf" or not job.has_result:
            raise JobNotFoundError  # noqa: TRY301 - value-free unavailable artifact
        path = artifact_store().path_for(job.id, "result")
        with path.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        filename = ""
        with suppress(ArtifactError):
            filename = artifact_store().read(job.id, "name").decode("utf-8", errors="replace")
        return enqueue_from_path(
            "apply_pdf",
            filename=filename,
            input_path=path,
            input_digest=digest,
            keys_bytes=json.dumps(body).encode(),
            policy=policy,
        )
    except JobQueueFullError as error:
        raise _error(PdfReviewError("pdf_busy")) from error
    except (JobNotFoundError, FileNotFoundError) as error:
        msg = "pdf_unavailable"
        raise ApiError(msg, "Предпросмотр недоступен. Загрузите файл заново.", 404) from error


@router.post("/restore-pdf", status_code=202)
async def restore_pdf(
    request: Request,
    file: Annotated[UploadFile | None, File()] = None,
    keys: Annotated[UploadFile | None, File()] = None,
    archive: Annotated[UploadFile | None, File()] = None,
    processing_profile: Annotated[Profile | None, Form()] = None,
) -> JobAccepted:
    form = await request.form()
    fields = [name for name, _ in form.multi_items()]
    if len(fields) != len(set(fields)) or set(fields) - {"processing_profile"} not in ({"file", "keys"}, {"archive"}):
        code = "pdf_invalid_keys"
        raise ApiError(code, "Выберите одну пару PDF + YAML либо один ZIP без лишних файлов.", 422)
    if not (
        (archive is not None and file is None and keys is None)
        or (archive is None and file is not None and keys is not None)
    ):
        msg = "pdf_invalid_keys"
        raise ApiError(msg, "Выберите PDF и отдельный YAML вместе либо ZIP с обоими файлами.", 422)
    staged = []
    policy = bind(processing_profile, "pdf", get_settings()) if processing_profile is not None else None
    try:
        upload = archive or file
        assert upload is not None  # noqa: S101 - validated exclusive input envelope above
        source = await stage_upload(upload, limits=DocxLimits(MAX_ARTIFACT_BYTES, MAX_ARTIFACT_BYTES))
        staged.append(source)
        key_data = b"archive"
        if keys is not None:
            key_upload = await stage_upload(keys, limits=DocxLimits(16 * 1024**2, 16 * 1024**2))
            staged.append(key_upload)
            key_data = await run_blocking(key_upload.path.read_bytes)
        try:
            return await run_blocking(
                enqueue_from_path,
                "restore_pdf",
                filename=upload.filename or "",
                input_path=source.path,
                input_digest=source.sha256,
                keys_bytes=key_data,
                policy=policy,
            )
        except JobQueueFullError as error:
            raise _error(PdfReviewError("pdf_busy")) from error
    except UploadTooLargeError as error:
        msg = "pdf_recovery_limit"
        raise ApiError(msg, "PDF/ZIP должен быть не больше 128 МиБ, YAML — не больше 16 МиБ.", 413) from error
    finally:
        for item in staged:
            await run_blocking(cleanup, item)


def _result_entry(job_id: str, kind: str) -> tuple[bytes, str]:
    try:
        job = job_repository().get(job_id)
        if not job.has_result or job.kind not in ("apply_pdf", "restore_pdf"):
            raise JobNotFoundError  # noqa: TRY301 - value-free unavailable artifact
        name = "keys.yaml" if kind == "keys" else ("masked.pdf" if job.kind == "apply_pdf" else "restored.pdf")
        if kind == "keys" and job.kind != "apply_pdf":
            raise JobNotFoundError  # noqa: TRY301 - value-free unavailable artifact
        with zipfile.ZipFile(artifact_store().path_for(job_id, "result")) as result:
            info = result.getinfo(name)
            if info.file_size > (16 * 1024**2 if kind == "keys" else MAX_ARTIFACT_BYTES):
                raise JobNotFoundError  # noqa: TRY301 - value-free unavailable artifact
            return result.read(info), name
    except (JobNotFoundError, FileNotFoundError, KeyError, zipfile.BadZipFile) as error:
        msg = "pdf_unavailable"
        raise ApiError(msg, "Результат недоступен или срок хранения истёк.", 404) from error


@router.get("/pdf-results/{job_id}/{kind}")
async def result_entry(job_id: str, kind: str) -> Response:
    if kind not in ("pdf", "keys"):
        msg = "pdf_unavailable"
        raise ApiError(msg, "Результат недоступен.", 404)
    data, name = await run_blocking(_result_entry, job_id, kind)
    return Response(
        data,
        media_type="application/yaml" if kind == "keys" else "application/pdf",
        headers={"Cache-Control": "no-store", "Content-Disposition": f'attachment; filename="{name}"'},
    )
