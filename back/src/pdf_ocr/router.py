"""Private durable scanned-PDF review endpoints; same-origin proxy only."""

import json
import zipfile
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, File, Form, Request, Response, UploadFile

from src.errors import ApiError
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.repository import JobNotFoundError, JobQueueFullError
from src.jobs.routing import enqueue_from_path
from src.jobs.schemas import JobAccepted
from src.masking.docx_validation import DocxLimits
from src.masking.executor import run_blocking, run_cpu
from src.masking.profiles import parse_snapshot
from src.private_workspace import private_workspace
from src.uploads import UploadTooLargeError, cleanup, stage_upload

from .entities import type_catalogue, validate_types
from .isolated import run
from .limits import MAX_ARTIFACT_BYTES, MAX_UPLOAD_BYTES, PIPELINE_VERSION, PdfReviewError
from .runtime import digest as runtime_digest

router = APIRouter(tags=["pdf-review"])
_MESSAGES = {
    "pdf_busy": "Обработка PDF уже выполняется. Повторите позже.",
    "pdf_page_limit": "Допускается от 1 до 40 страниц PDF без пароля.",
    "pdf_pixel_limit": "Страница превышает 10 миллионов пикселей при 200 DPI.",
    "pdf_stale_review": "Источник или предпросмотр изменился. Запустите анализ заново.",
    "pdf_unresolved": "Примите или отклоните все предложения перед выгрузкой.",
    "pdf_page_unreviewed": "Завершите ручную проверку всех непроверенных страниц.",
    "pdf_invalid_region": "Некорректная область маски. Выделите её внутри страницы.",
    "pdf_region_conflict": "Области пересекаются. Уточните границы или отклоните лишнее предложение.",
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


def _submit(
    path: Path, digest: str, include: bool, labels: tuple[str, ...] | None = None, profile: dict | None = None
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
            keys_bytes=json.dumps(
                {
                    "include_amounts": include,
                    "pipeline_version": PIPELINE_VERSION,
                    "runtime_digest": runtime_digest(),
                    "selected_types": labels,
                    **({"profile_snapshot": profile} if profile is not None else {}),
                }
            ).encode(),
        )
    except JobQueueFullError as error:
        msg = "pdf_busy"
        raise ApiError(msg, _MESSAGES["pdf_busy"], 429) from error


@router.post("/review-pdf", status_code=202)
async def review_pdf(
    file: Annotated[UploadFile, File()],
    include_amounts: Annotated[bool, Form()] = False,
    selected_types: Annotated[str | None, Form()] = None,
    profile_snapshot: Annotated[str | None, Form()] = None,
) -> JobAccepted:
    try:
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
        return await run_blocking(_submit, staged.path, staged.sha256, include_amounts, labels, profile)
    finally:
        await run_blocking(cleanup, staged)


@router.get("/pdf-review-types")
async def review_types() -> dict:
    return await run_blocking(type_catalogue)


@router.get("/pdf-review/{job_id}")
async def metadata(job_id: str) -> Response:
    data = await run_blocking(_entries, job_id, "review.json")
    assert isinstance(data, bytes)  # noqa: S101 - internal overload narrowing
    return Response(data, media_type="application/json", headers={"Cache-Control": "no-store"})


@router.get("/pdf-review/{job_id}/pages/{page}")
async def raster(job_id: str, page: int) -> Response:
    if not 1 <= page <= 40:
        msg = "invalid_page"
        raise ApiError(msg, "Страница недоступна.", 404)
    data = await run_blocking(_entries, job_id, f"page-{page:04d}.png")
    assert isinstance(data, bytes)  # noqa: S101 - internal overload narrowing
    return Response(data, media_type="image/png", headers={"Cache-Control": "no-store"})


def _apply(job_id: str, request: dict[str, Any]) -> bytes:
    entries = _entries(job_id)
    assert isinstance(entries, dict)  # noqa: S101 - internal overload narrowing
    root = artifact_store().path_for(job_id, "result").parent
    with private_workspace(root, ".pdf-export-") as temp:
        folder = Path(temp)
        for name, value in entries.items():
            (folder / name).write_bytes(value)
        (folder / "request.json").write_text(json.dumps(request), encoding="utf-8")
        try:
            run("export", folder)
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
    data = await run_cpu(_apply, body["job_id"], body)
    return Response(
        data,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="masked.pdf"', "Cache-Control": "no-store"},
    )
