"""Owner-checked confirmation and exact-original recovery endpoints."""

from __future__ import annotations

import asyncio
import contextlib
import json
import re
import threading
from collections.abc import AsyncIterator, Callable
from dataclasses import replace
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, Header, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from src.config import get_settings
from src.errors import ApiError
from src.jobs.repository import JobNotFoundError, JobQueueFullError
from src.jobs.routing import enqueue
from src.masking.docx_validation import upload_limits
from src.masking.executor import run_blocking, run_cpu
from src.masking.review_types import ReviewTypesError, parse_types, policy
from src.masking.schemas import MaskResponse, UnmaskRequest, UnmaskResponse
from src.office import batches, queue, service
from src.office.dependencies import office_repository
from src.office.isolated import OfficeNativeError, run
from src.office.jobs import keyring
from src.office.recovery import MAX_KEYS, MAX_ORIGINAL
from src.office.recovery_batch import MAX_PACKAGE_BYTES, MAX_PAIRS, BatchRecoveryError, restore_batch
from src.office.repository import OfficeConflictError, OfficeMissingError
from src.processing_profiles import ProcessingPolicy, Profile, bind
from src.uploads import UploadTooLargeError, cleanup, read_staged, stage_upload
lazy from src.jobs.schemas import JobAccepted


async def unique_fields(request: Request) -> None:
    if request.method != "POST" or not request.headers.get("content-type", "").lower().startswith(
        "multipart/form-data"
    ):
        return
    form = await request.form(max_files=2, max_fields=4 if request.url.path.endswith("/office/documents") else 2)
    allowed = (
        {"file", "keys", "processing_profile"}
        if request.url.path.endswith("/restore-original")
        else {"file", "selected_types"}
    )
    if request.url.path.endswith(("/restore-batch", "/restore-batch-progress")):
        allowed = {"file", "processing_profile"}
    if request.url.path.endswith("/office/documents"):
        allowed.update({"strict", "download_profile", "processing_profile"})
    elif request.url.path.endswith("/office/batches"):
        allowed.add("processing_profile")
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


@router.post("/strict-text")
async def strict_text(
    request: Request,
    processing_profile: Annotated[Literal["strict", "enhanced"], Header(alias="X-Processing-Profile")] = "strict",
) -> Response:
    service.enabled()
    service.actor()
    settings = get_settings()
    failure = "native_unavailable"
    message = "Одноразовый обработчик недоступен. Повторите позже."
    policy = bind(processing_profile, "txt", settings)
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > 1024**2:
            code = "file_too_large"
            raise ApiError(code, "TXT больше 1 МиБ.", 413)
    try:
        text = data.decode("utf-8-sig")
        if not text.strip() or len(text) > settings.max_text_chars:
            raise ValueError  # noqa: TRY301
    except ValueError:
        code = "invalid_text"
        raise ApiError(code, "Проверьте размер и кодировку TXT (UTF-8).", 422) from None
    try:
        result = await run_blocking(run, text.encode(), {"kind": "txt", "action": "mask"}, policy=policy)
        payload = MaskResponse.model_validate_json(result["result.json"])
    except ValueError, KeyError, OSError:
        raise ApiError(failure, message, 503) from None
    return Response(payload.model_dump_json(), media_type="application/json", headers={"Cache-Control": "no-store"})


@router.get("/features")
async def features() -> dict:
    settings = get_settings()
    return {
        "synthetic_only": settings.auth_access_mode == "temporary",
        "strict_pdf": bool(settings.strict_pdf_socket),
        "enhanced_pdf": bool(settings.enhanced_pdf_socket),
        "basic_pdf": bool(settings.basic_pdf_socket),
        "enhanced": bool(
            settings.enhanced_runner_socket
            and settings.office_confirmation_enabled
            and settings.original_recovery_enabled
        ),
        "strict": bool(
            settings.strict_runner_socket
            and settings.office_confirmation_enabled
            and settings.original_recovery_enabled
        ),
        "confirmation": settings.office_confirmation_enabled,
        "original_recovery": settings.original_recovery_enabled,
        "batch": settings.office_batch_enabled,
        "rtf": settings.rtf_import_enabled,
        "xlsm": settings.xlsm_import_enabled,
    }


@router.post("/protected-text-unmask")
async def protected_text_unmask(
    request: Request,
    processing_profile: Annotated[Literal["strict", "enhanced"], Header(alias="X-Processing-Profile")],
) -> Response:
    service.enabled()
    service.actor()
    settings = get_settings()
    policy = bind(processing_profile, "txt", settings)
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > 8 * 1024**2:
            code = "file_too_large"
            raise ApiError(code, "Слишком большой текст или ключ YAML.", 413)
    try:
        payload = UnmaskRequest.model_validate_json(body)
    except ValueError as error:
        code = "invalid_keys"
        raise ApiError(code, "Проверьте текст и ключ YAML.", 422) from error
    if len(payload.text) > settings.max_text_chars or len(payload.keys) > settings.max_keys_chars:
        code = "file_too_large"
        raise ApiError(code, "Слишком большой текст или ключ YAML.", 413)
    try:
        result = await run_blocking(
            run, payload.text.encode(), {"kind": "txt", "action": "unmask"}, keys=payload.keys.encode(), policy=policy
        )
        response = UnmaskResponse.model_validate_json(result["result.json"])
    except OfficeNativeError as error:
        if str(error) == "native_unavailable":
            code = "profile_unavailable"
            raise ApiError(code, "Обработчик выбранного профиля ИБ недоступен.", 503) from None
        code = "protected_text_invalid"
        raise ApiError(code, "Не удалось восстановить текст. Проверьте ключ YAML.", 422) from None
    except (OSError, ValueError, KeyError) as error:
        code = "protected_text_unavailable"
        raise ApiError(code, "Не удалось восстановить текст с выбранным профилем ИБ.", 422) from error
    return Response(response.model_dump_json(), media_type="application/json", headers={"Cache-Control": "no-store"})


@router.get("/documents")
async def documents() -> dict:
    service.enabled()
    rows = await guarded(lambda: office_repository().recent(service.actor()))
    return {"documents": [await guarded(service.state, str(row["id"])) for row in rows]}


@router.get("/documents-overview")
async def documents_overview() -> dict:
    return await guarded(service.overview)


@router.post("/documents", status_code=202)
async def upload(
    file: Annotated[UploadFile, File()],
    selected_types: Annotated[str | None, Form()] = None,
    strict: Annotated[str | None, Form()] = None,
    download_profile: Annotated[Literal["basic", "enhanced", "strict"], Form()] = "basic",
    processing_profile: Annotated[Profile | None, Form()] = None,
) -> dict:
    service.enabled()
    if strict is not None and (strict != "1" or not get_settings().strict_runner_socket):
        code = "native_unavailable"
        raise ApiError(code, "Строгий обработчик недоступен.", 503)
    if strict and processing_profile not in (None, "strict"):
        code = "invalid_processing_profile"
        raise ApiError(code, "Укажите один профиль ИБ для документа.", 422)
    labels = await run_blocking(requested_types, selected_types)
    try:
        staged = await stage_upload(file)
    except UploadTooLargeError:
        msg = "file_too_large"
        raise ApiError(msg, "Файл больше 25 МиБ.", 413) from None
    try:
        data = await run_blocking(read_staged, staged)
        return await guarded(
            service.create,
            data,
            file.filename or "document.docx",
            labels,
            strict=strict == "1",
            download_profile=download_profile,
            processing_profile=processing_profile,
        )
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
    return await guarded(service.launch, document_id, request.revision, "retry")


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
async def restore(
    file: Annotated[UploadFile, File()],
    keys: Annotated[UploadFile, File()],
    processing_profile: Annotated[Profile | None, Form()] = None,
) -> JobAccepted:
    service.enabled()
    service.actor()
    policy = bind(processing_profile, "portable", get_settings()) if processing_profile is not None else None
    staged = []
    try:
        for item, limit in ((file, MAX_ORIGINAL), (keys, MAX_KEYS)):
            staged.append(await stage_upload(item, limits=replace(upload_limits(), max_upload_bytes=limit)))
        source, capsule = [await run_blocking(read_staged, item) for item in staged]
        return await guarded(
            enqueue,
            "restore_original",
            input_bytes=source,
            keys_bytes=capsule,
            filename=file.filename or "",
            policy=policy,
        )
    except UploadTooLargeError:
        msg = "file_too_large"
        raise ApiError(msg, "Документ или ключ превышает допустимый размер.", 413) from None
    finally:
        for item in staged:
            await run_blocking(cleanup, item)


class BatchStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    documents: list[str] = Field(min_length=1, max_length=MAX_PAIRS)


def _batch_failure_detail(error: BatchRecoveryError) -> str:
    reasons = {
        "invalid_member": "запись в архиве повреждена или не поддерживается.",
        "missing_pair": "отсутствует документ или его YAML.",
        "mismatched_pair": "ключ не подходит, повреждён или документ был изменён.",
        "too_large": "размер восстановленных файлов превышает 100 МиБ.",
    }
    if error.number:
        return f"Файл document-{error.number}: {reasons[error.reason]}"
    return "ZIP-комплект повреждён или содержит неподдерживаемые файлы."


def _restore_batch(
    source: bytes, report: Callable[[str, int], None] | None = None, policy: ProcessingPolicy | None = None
) -> bytes:
    if policy is None or policy.profile == "basic":
        from src.jobs.capacity import native_operation  # noqa: PLC0415

        with native_operation(get_settings(), "generic", "basic", format_group="zip"):
            return restore_batch(source, keyring(), report)
    try:
        result = run(source, {"kind": "zip", "action": "restore_batch"}, policy=policy, batch_progress=report)
    except OfficeNativeError as error:
        code = "profile_processing_failed"
        raise ApiError(code, "Не удалось восстановить пакет в выбранном профиле ИБ.", 503) from error
    if "error.json" in result:
        error = json.loads(result["error.json"])
        number, reason = error["number"], error["reason"]
        if (
            number is not None and (not isinstance(number, str) or not re.fullmatch(r"[0-9]{3}", number))
        ) or reason not in (
            "invalid_member",
            "missing_pair",
            "mismatched_pair",
            "too_large",
        ):
            raise BatchRecoveryError
        raise BatchRecoveryError(number, reason)
    return result["originals.zip"]


async def _batch_input(file: UploadFile) -> bytes:
    batches.enabled()
    service.actor()
    try:
        staged = await stage_upload(file, limits=replace(upload_limits(), max_upload_bytes=MAX_PACKAGE_BYTES))
    except UploadTooLargeError:
        code = "file_too_large"
        raise ApiError(code, "ZIP больше 100 МиБ.", 413) from None
    try:
        return await run_blocking(read_staged, staged)
    finally:
        await run_blocking(cleanup, staged)


@router.post("/restore-batch")
async def restore_batch_archive(
    file: Annotated[UploadFile, File()], processing_profile: Annotated[Profile | None, Form()] = None
) -> Response:
    policy = bind(processing_profile, "zip", get_settings()) if processing_profile is not None else None
    try:
        result = await run_cpu(_restore_batch, await _batch_input(file), policy=policy)
    except BatchRecoveryError as error:
        code = "invalid_batch_recovery"
        raise ApiError(code, _batch_failure_detail(error), 422) from None
    return Response(
        result,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="originals.zip"', "Cache-Control": "no-store"},
    )


@router.post("/restore-batch-progress")
async def restore_batch_progress(
    file: Annotated[UploadFile, File()], processing_profile: Annotated[Profile | None, Form()] = None
) -> Response:
    source = await _batch_input(file)
    policy = bind(processing_profile, "zip", get_settings()) if processing_profile is not None else None

    async def stream() -> AsyncIterator[bytes]:
        events: asyncio.Queue[dict | bytes | None] = asyncio.Queue()
        loop = asyncio.get_running_loop()
        stopped = threading.Event()

        def report(number: str, step: int) -> None:
            if stopped.is_set():
                raise InterruptedError
            loop.call_soon_threadsafe(events.put_nowait, {"type": "progress", "number": number, "step": step})

        async def produce() -> None:
            try:
                events.put_nowait(await run_cpu(_restore_batch, source, report, policy))
            except BatchRecoveryError as error:
                events.put_nowait(
                    {
                        "type": "error",
                        "detail": _batch_failure_detail(error),
                        "number": error.number,
                        "reason": error.reason,
                    }
                )
            except Exception:  # noqa: BLE001 - stream headers have already been sent
                events.put_nowait({"type": "error", "detail": "Не удалось восстановить пакет."})
            finally:
                events.put_nowait(None)

        worker = asyncio.create_task(produce())
        try:
            yield b'{"type":"started"}\n'
            while (event := await events.get()) is not None:
                if isinstance(event, bytes):
                    yield b'{"type":"result"}\n'
                    for offset in range(0, len(event), 64 * 1024):
                        yield event[offset : offset + 64 * 1024]
                else:
                    yield json.dumps(event, ensure_ascii=False).encode() + b"\n"
        finally:
            stopped.set()
            worker.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await worker

    return StreamingResponse(
        stream(),
        media_type="application/vnd.kashtanka.batch-progress",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.post("/batches", status_code=202)
async def upload_batch(
    file: Annotated[UploadFile, File()],
    selected_types: Annotated[str | None, Form()] = None,
    processing_profile: Annotated[Profile | None, Form()] = None,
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
            batches.create,
            await run_blocking(read_staged, staged),
            file.filename or "batch.zip",
            labels,
            processing_profile,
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


@router.post("/batches/{batch_id}/package")
async def batch_package(batch_id: str, request: BatchStart) -> Response:
    value = await guarded(batches.export_package, batch_id, request.documents)
    return Response(
        value,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="office-batch.zip"', "Cache-Control": "no-store"},
    )


@router.delete("/batches/{batch_id}")
async def delete_batch(batch_id: str) -> dict:
    return await guarded(batches.delete, batch_id)


@router.delete("/queue")
async def clear_queue(response: Response) -> dict[str, int]:
    """Remove all owner queue entries, not only the currently visible page."""
    response.headers["Cache-Control"] = "no-store"
    return await guarded(queue.clear)


@router.delete("/queue/pdf/{document_id}")
async def delete_queue_pdf(document_id: str, response: Response) -> dict[str, bool]:
    response.headers["Cache-Control"] = "no-store"
    try:
        return await guarded(queue.delete_pdf, document_id)
    except JobNotFoundError:
        code = "job_not_found"
        raise ApiError(code, "Документ недоступен.", 404) from None
