"""Durable conversion routes included beneath the app's /api router."""

import io
import json
import re
import shutil
import zipfile
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, File, Request, Response, UploadFile

from src.errors import ApiError
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.repository import JobNotFoundError, JobQueueFullError
from src.jobs.routing import enqueue_from_path
from src.masking.docx_validation import DocxLimits
from src.masking.executor import run_blocking, run_cpu
from src.pdf_ocr.limits import MAX_ARTIFACT_BYTES, MAX_PAGES, MAX_UPLOAD_BYTES, PdfReviewError
from src.pdf_ocr.runtime import digest as runtime_digest
from src.private_workspace import private_workspace
from src.uploads import UploadTooLargeError, cleanup, stage_upload
lazy from src.jobs.schemas import JobAccepted

from .runner import run
from .service import MAX_EDIT_BYTES, MAX_REVIEW_BYTES, VERSION
from .spelling_router import router as spelling_router

router = APIRouter(prefix="/pdf-to-docx", tags=["pdf-to-docx"])
router.include_router(spelling_router)


def _error(error: PdfReviewError) -> ApiError:
    return ApiError(
        error.code,
        "Проверьте страницы, исправления и соответствие исходному PDF.",
        429 if error.code == "pdf_busy" else 422,
    )


def _ready(job_id: str) -> Path:
    try:
        job = job_repository().get(job_id)
        if job.kind != "review_pdf_docx" or not job.has_result:
            msg = "pdf_unavailable"
            raise PdfReviewError(msg)
        return artifact_store().path_for(job_id, "result")
    except (JobNotFoundError, ValueError) as error:
        msg = "pdf_unavailable"
        raise ApiError(msg, "Предпросмотр недоступен. Загрузите файл заново.", 404) from error


def _inventory(archive: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    infos = archive.infolist()
    if (
        not 1 <= len(infos) <= MAX_PAGES + 1
        or len({i.filename for i in infos}) != len(infos)
        or sum(i.file_size for i in infos) > MAX_ARTIFACT_BYTES
    ):
        msg = "pdf_artifact_limit"
        raise PdfReviewError(msg)
    if any(
        i.is_dir() or (i.filename != "review.json" and not re.fullmatch(r"page-[0-9]{4}\.png", i.filename))
        for i in infos
    ):
        msg = "pdf_invalid_artifact"
        raise PdfReviewError(msg)
    if "review.json" not in {i.filename for i in infos} or archive.getinfo("review.json").file_size > MAX_REVIEW_BYTES:
        msg = "pdf_invalid_artifact"
        raise PdfReviewError(msg)
    return infos


def _entry(job_id: str, name: str) -> bytes:
    try:
        with zipfile.ZipFile(_ready(job_id)) as archive:
            _inventory(archive)
            return archive.read(name)
    except PdfReviewError as error:
        raise _error(error) from error
    except (FileNotFoundError, KeyError, zipfile.BadZipFile) as error:
        msg = "pdf_unavailable"
        raise ApiError(msg, "Предпросмотр недоступен. Загрузите файл заново.", 404) from error


def _submit(path: Path, source_digest: str, *, filename: str = "") -> JobAccepted:
    with path.open("rb") as stream:
        if stream.read(5) != b"%PDF-":
            msg = "pdf_invalid_file"
            raise ApiError(msg, "Загрузите PDF без пароля.", 415)
    try:
        return enqueue_from_path(
            "review_pdf_docx",
            input_path=path,
            input_digest=source_digest,
            filename=filename,
            keys_bytes=json.dumps({"pipeline_version": VERSION, "runtime_digest": runtime_digest()}).encode(),
        )
    except JobQueueFullError as error:
        msg = "pdf_busy"
        raise ApiError(msg, "Обработка PDF уже выполняется. Повторите позже.", 429) from error


@router.post("", status_code=202)
async def submit(file: Annotated[UploadFile, File()]) -> JobAccepted:
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        msg = "invalid_extension"
        raise ApiError(msg, "Файл должен иметь расширение .pdf.", 415)
    try:
        staged = await stage_upload(file, limits=DocxLimits(MAX_UPLOAD_BYTES, MAX_UPLOAD_BYTES))
    except UploadTooLargeError as error:
        msg = "pdf_upload_limit"
        raise ApiError(msg, "PDF больше 25 МиБ.", 413) from error
    try:
        return await run_blocking(_submit, staged.path, staged.sha256, filename=file.filename)
    finally:
        await run_blocking(cleanup, staged)


@router.get("/{job_id}")
async def metadata(job_id: str) -> Response:
    return Response(
        await run_blocking(_entry, job_id, "review.json"),
        media_type="application/json",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/{job_id}/pages/{page}")
async def raster(job_id: str, page: int) -> Response:
    if not 1 <= page <= MAX_PAGES:
        msg = "pdf_not_found"
        raise ApiError(msg, "Страница не найдена.", 404)
    return Response(
        await run_blocking(_entry, job_id, f"page-{page:04d}.png"),
        media_type="image/png",
        headers={"Cache-Control": "no-store"},
    )


def _export(job_id: str, payload: bytes, action: str = "export") -> bytes:
    result_path = _ready(job_id)
    with private_workspace(result_path.parent, ".pdf-docx-export-") as temp:
        folder = Path(temp)
        folder.chmod(0o700)
        try:
            with zipfile.ZipFile(result_path) as archive:
                for info in _inventory(archive):
                    with archive.open(info) as source, (folder / info.filename).open("xb") as target:
                        shutil.copyfileobj(source, target, 64 * 1024)
            source_path = artifact_store().path_for(job_id, "input")
            if source_path.stat().st_size > MAX_UPLOAD_BYTES:
                msg = "pdf_upload_limit"
                raise PdfReviewError(msg)  # noqa: TRY301 - export cleanup boundary
            shutil.copyfile(source_path, folder / "source.pdf")
            (folder / "request.json").write_bytes(payload)

            def checkpoint() -> None:
                _ready(job_id)

            run(action, folder, checkpoint=checkpoint)
            _ready(job_id)
            if action == "xlsx":
                stream = io.BytesIO()
                with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:
                    archive.write(folder / "recognized.xlsx", "recognized.xlsx")
                    archive.write(folder / "handoff.json", "handoff.json")
                return stream.getvalue()
            return (folder / ("recognized.xlsx" if action == "xlsx" else "recognized.docx")).read_bytes()
        except PdfReviewError as error:
            raise _error(error) from error
        except (FileNotFoundError, KeyError, zipfile.BadZipFile) as error:
            msg = "pdf_unavailable"
            raise ApiError(msg, "Предпросмотр недоступен. Загрузите файл заново.", 404) from error


async def _corrected(job_id: str, request: Request, action: str) -> Response:
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > MAX_EDIT_BYTES:
            msg = "pdf_edit_limit"
            raise ApiError(msg, "Исправления больше 2 МиБ.", 413)
    try:
        if not isinstance(json.loads(data), dict):
            raise TypeError  # noqa: TRY301 - JSON envelope boundary
    except (ValueError, TypeError) as error:
        msg = "pdf_invalid_request"
        raise ApiError(msg, "Ожидаются исправления страниц в JSON.", 422) from error
    result = await run_cpu(_export, job_id, bytes(data), action)
    extension = "zip" if action == "xlsx" else "docx"
    mime = (
        "application/zip"
        if action == "xlsx"
        else "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    return Response(
        result,
        media_type=mime,
        headers={"Cache-Control": "no-store", "Content-Disposition": f'attachment; filename="recognized.{extension}"'},
    )


@router.post("/{job_id}/docx")
async def export(job_id: str, request: Request) -> Response:
    return await _corrected(job_id, request, "export")


@router.post("/{job_id}/xlsx")
async def export_xlsx(job_id: str, request: Request) -> Response:
    return await _corrected(job_id, request, "xlsx")
