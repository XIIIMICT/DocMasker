"""Masking and unmasking API router."""

import base64
import json
import re
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.responses import JSONResponse
from pydantic import TypeAdapter, ValidationError

from src.config import get_settings
from src.errors import ApiError
from src.jobs.cache import build_cache_key, canonical_json, fingerprint_for
from src.jobs.capacity import native_operation
from src.jobs.dependencies import result_cache
from src.jobs.repository import JobQueueFullError
from src.jobs.routing import (
    count_docx_paragraphs,
    enqueue,
    enqueue_docx_review,
    enqueue_docx_review_apply,
    enqueue_xlsx_review,
    needs_job,
)
from src.masking.config import SCHEMA_VERSION, get_config
from src.uploads import UploadTooLargeError, cleanup, stage_upload

from .archives import mask_archive, mask_xlsx_archive, restore_archive, restore_xlsx_archive
from .batch_archive import BatchArchiveError, BatchLimits, inspect_batch
from .core_metadata import CoreMetadataError
from .docx_service import (
    CoverageReport,
    OoxmlPackageError,
    apply_docx_review_in_memory,
    locate_docx_review_selection,
    mask_docx_in_memory,
    review_docx_in_memory,
    search_docx_review_text,
    unmask_docx_in_memory,
)
from .docx_validation import DocxValidationError, upload_limits, validate_docx_package, validate_docx_package_path
from .executor import ExecutorBusyError, run_blocking, run_cpu
from .mapping import KeysValidationError, MaskKeys, placeholders_from_document, validate_keys_yaml
from .ooxml.manifest import build_mask_manifest, build_unmask_manifest
from .profiles import parse_snapshot
from .review_sessions import ReviewSessionError, review_session_store, validate_xlsx_path
from .review_types import Format, ReviewTypesError, analysis_context, catalogue, parse_types
from .rule_based import get_masker
from .schemas import (
    LabelsResponse,
    MaskedEntity,
    MaskRequest,
    MaskResponse,
    ReviewDecision,
    ReviewProposal,
    UnmaskRequest,
    UnmaskResponse,
    XlsxReviewAssignment,
    XlsxReviewSearchHit,
)
from .service import mask_document, mask_stats, unmask_document
from .variant_keys import VariantKeysError
from .xlsm_input import ExcelInputError, normalize_xlsm_to_xlsx
from .xlsx_manual_money import ManualMoneySelection, ManualMoneySelectionError
from .xlsx_money_export import MoneyExportReview, XlsxMoneyDecisionError
from .xlsx_money_package import MoneyRecoveryError, MoneySafetyError
from .xlsx_service import (
    apply_xlsx_review_in_memory,
    inspect_xlsx_in_memory,
    locate_xlsx_manual_money,
    mask_xlsx_in_memory,
    preview_xlsx_in_memory,
    review_xlsx_in_memory,
    review_xlsx_preview_in_memory,
    search_xlsx_review_in_memory,
    unmask_xlsx_in_memory,
    xlsx_money_export_impact,
)

if TYPE_CHECKING:
    from src.jobs.models import JobKind

router = APIRouter(tags=["masking"])


def _admitted[T](format_group: str, function: Callable[..., T], *args: object, **kwargs: object) -> T:
    with native_operation(get_settings(), "generic", "basic", format_group=format_group):
        return function(*args, **kwargs)


async def _document_work[T](format_group: str, function: Callable[..., T], *args: object, **kwargs: object) -> T:
    if get_settings().parallel_processing_enabled:
        return await run_cpu(_admitted, format_group, function, *args, **kwargs)
    return await run_cpu(function, *args, **kwargs)


async def _document_io[T](format_group: str, function: Callable[..., T], *args: object, **kwargs: object) -> T:
    if get_settings().parallel_processing_enabled:
        return await run_blocking(_admitted, format_group, function, *args, **kwargs)
    return await run_blocking(function, *args, **kwargs)


@router.get("/labels", response_model=LabelsResponse)
async def labels_endpoint() -> LabelsResponse:
    """Return the single canonical label catalogue (read-only, runtime source)."""
    return LabelsResponse(
        schema_version=SCHEMA_VERSION,
        labels=[{"id": label, "title": title} for label, title in get_config().labels.entries],
    )


@router.get("/review-types")
async def review_types_endpoint(document_format: Annotated[Format, Query(alias="format")]) -> dict[str, object]:
    return dict(await run_blocking(catalogue, document_format))


async def _selected_types(kind: Format, raw: str | None, request: Request) -> tuple[str, ...] | None:
    if raw is None and "selected_types" in await request.form():
        raw = ""
    try:
        return parse_types(kind, raw)
    except ReviewTypesError as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error


_DOCX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_ZIP_CONTENT_TYPE = "application/zip"
_XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_XLSX_ASSIGNMENTS = TypeAdapter(list[XlsxReviewAssignment])


@router.post("/review-batch/inspect")
async def inspect_review_batch(file: Annotated[UploadFile, File(description="Batch ZIP")]) -> Response:
    """List a staged ZIP without opening any embedded document."""
    if not get_settings().office_batch_preview_enabled:
        raise HTTPException(status_code=404, detail="Проверка ZIP-пакетов выключена.")
    if not (file.filename or "").lower().endswith(".zip"):
        raise HTTPException(status_code=415, detail="Ожидается ZIP с файлами DOCX и RTF.")
    limits = BatchLimits()
    try:
        staged = await stage_upload(file, limits=replace(upload_limits(), max_upload_bytes=limits.archive_bytes))
    except UploadTooLargeError as error:
        raise HTTPException(status_code=413, detail=str(error)) from error
    try:
        entries = await _document_io("zip", inspect_batch, staged.path, limits)
    except BatchArchiveError as error:
        code = str(error)
        too_large = code in {
            "batch_archive_too_large",
            "batch_expanded_too_large",
            "batch_member_too_large",
            "batch_entry_count",
        }
        detail = (
            "Пакет превышает лимит размера или числа файлов."
            if too_large
            else "Не удалось принять ZIP. Проверьте формат и содержимое."
        )
        raise HTTPException(status_code=413 if too_large else 422, detail=detail) from None
    except ExecutorBusyError as error:
        raise _busy() from error
    finally:
        await run_blocking(cleanup, staged)
    return JSONResponse(
        {"entries": [{"id": e.index, "name": e.display_name, "size": e.size, "kind": e.kind} for e in entries]},
        headers={"Cache-Control": "no-store"},
    )


def _normalize_staged_xlsm(path: Path, size_limit: int) -> None:
    normalized = normalize_xlsm_to_xlsx(path.read_bytes(), size_limit)
    path.write_bytes(normalized)


@router.post("/review-session")
async def create_review_session(file: Annotated[UploadFile, File(description="DOCX or Excel file")]) -> dict[str, str]:
    """Store a validated review source once in the private TTL spool."""
    name = (file.filename or "").lower()
    importing_xlsm = name.endswith(".xlsm") and get_settings().xlsm_review_import_enabled
    extension = "docx" if name.endswith(".docx") else "xlsx" if name.endswith(".xlsx") or importing_xlsm else ""
    if not extension:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Поддерживаются только файлы .docx и .xlsx.",
        )
    limits = upload_limits()
    if importing_xlsm:
        # Keep the pilot smaller than the general Office endpoint.
        limits = replace(limits, max_upload_bytes=min(limits.max_upload_bytes, 8 * 1024 * 1024))
    try:
        staged = await stage_upload(file, limits=limits)
    except UploadTooLargeError as error:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail=str(error)) from error
    try:
        try:
            if extension == "docx":
                await _document_io("docx", validate_docx_package_path, staged.path, upload_limits())
            else:
                limit = limits.max_upload_bytes
                if importing_xlsm:
                    await _document_io("xlsm", _normalize_staged_xlsm, staged.path, limit)
                await _document_io("xlsx", validate_xlsx_path, staged.path, limit)
            store = review_session_store()
            await run_blocking(store.cleanup_expired)
            session_id = await run_blocking(store.create, staged.path, extension)
        except (DocxValidationError, ReviewSessionError, ExcelInputError) as error:
            code = (
                error.http_status if isinstance(error, DocxValidationError) else status.HTTP_422_UNPROCESSABLE_CONTENT
            )
            raise HTTPException(status_code=code, detail=str(error)) from error
        else:
            return {"session_id": session_id}
    finally:
        await run_blocking(cleanup, staged)


async def _review_source(
    file: UploadFile | None,
    session_id: str | None,
    extension: str,
) -> bytes:
    """Resolve a review source from its private session or the legacy upload."""
    if session_id:
        try:
            return await run_blocking(review_session_store().read, session_id, extension)
        except ReviewSessionError as error:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(error)) from error
    if file is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Документ не выбран.")
    expected = f".{extension}"
    if not file.filename or not file.filename.lower().endswith(expected):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Файл должен иметь расширение {expected}.",
        )
    limit = get_settings().max_upload_mb * 1024 * 1024
    source = await file.read(limit + 1)
    if len(source) > limit:
        detail = "Файл Excel превышает допустимый размер." if extension == "xlsx" else "Файл больше допустимого."
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail=detail)
    return source


def _parse_xlsx_assignments(raw: str) -> list[XlsxReviewAssignment]:
    try:
        return _XLSX_ASSIGNMENTS.validate_json(raw)
    except ValidationError as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Некорректное назначение типа в Excel."
        ) from error


def _parse_xlsx_money_review(raw: str, *, enabled: bool = True) -> MoneyExportReview | None:
    if not raw:
        return None
    if not enabled:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Выявление сумм выключено. Денежные решения не применены; включите опцию и повторите проверку.",
        )
    try:
        return MoneyExportReview.model_validate_json(raw)
    except ValidationError as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Некорректные решения по суммам Excel."
        ) from error


@router.post("/review-xlsx")
async def review_xlsx_endpoint(
    request: Request,
    response: Response,
    assignments: Annotated[str, Form(description="JSON row and column assignments")] = "[]",
    async_review: Annotated[bool, Form(description="Run as a durable job and report progress")] = False,
    include_amounts: Annotated[bool, Form(description="Include separate read-only money analysis")] = True,
    file: Annotated[UploadFile | None, File(description="XLSX file to review")] = None,
    session_id: Annotated[str | None, Form()] = None,
    filename: Annotated[str, Form()] = "document.xlsx",
    selected_types: Annotated[str | None, Form()] = None,
    profile_snapshot: Annotated[str | None, Form()] = None,
) -> Any:  # noqa: ANN401 - synchronous response or durable job acceptance
    """Detect proposals in workbook cells without modifying the source."""
    response.headers["Cache-Control"] = "no-store"
    chosen = await _selected_types("xlsx", selected_types, request)
    try:
        profile = await run_blocking(parse_snapshot, profile_snapshot, "xlsx", chosen)
    except ReviewTypesError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    source = await _review_source(file, session_id, "xlsx")
    if not source:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
    if not session_id and len(source) > get_settings().max_upload_mb * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Файл Excel превышает допустимый размер."
        )
    axis_assignments = _parse_xlsx_assignments(assignments)
    if async_review:
        try:
            accepted = await run_blocking(
                enqueue_xlsx_review,
                input_bytes=source,
                filename=filename if session_id else (file.filename if file and file.filename else filename),
                assignments=json.dumps(
                    {
                        "assignments": [item.model_dump() for item in axis_assignments],
                        "include_amounts": include_amounts,
                        "selected_types": chosen,
                        **({"profile_snapshot": profile} if profile is not None else {}),
                    },
                    ensure_ascii=False,
                ).encode("utf-8"),
            )
            return JSONResponse(
                status_code=status.HTTP_202_ACCEPTED,
                content=accepted.model_dump(),
                headers={"Cache-Control": "no-store"},
            )
        except JobQueueFullError as error:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Очередь обработки занята. Попробуйте позже.",
            ) from error
    try:
        result = await _document_work(
            "xlsx",
            lambda: review_xlsx_in_memory(
                source, get_masker(), axis_assignments, include_amounts=include_amounts, selected_types=chosen
            ),
        )
        if profile is not None:
            analysis = result.get("analysis")
            if isinstance(analysis, dict):
                analysis["profile_snapshot"] = profile
        return result  # noqa: TRY300 - unified response for sync review
    except ExecutorBusyError as error:
        raise _busy() from error
    except ApiError:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Не удалось прочитать книгу Excel."
        ) from error


@router.post("/preview-xlsx")
async def preview_xlsx_endpoint(
    response: Response,
    sheet: Annotated[str, Form(description="Optional worksheet of the selected cell")] = "",
    row: Annotated[int, Form(description="Optional one-based selected row")] = 0,
    column: Annotated[int, Form(description="Optional one-based selected column")] = 0,
    file: Annotated[UploadFile | None, File(description="XLSX file to preview")] = None,
    session_id: Annotated[str | None, Form()] = None,
) -> dict[str, object]:
    """Return a bounded workbook preview without running the detectors."""
    response.headers["Cache-Control"] = "no-store"
    source = await _review_source(file, session_id, "xlsx")
    if not source:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
    if not session_id and len(source) > get_settings().max_upload_mb * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Файл Excel превышает допустимый размер."
        )
    try:
        return await _document_work("xlsx", lambda: inspect_xlsx_in_memory(source, sheet=sheet, row=row, column=column))
    except ExecutorBusyError as error:
        raise _busy() from error
    except ApiError:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Не удалось прочитать книгу Excel."
        ) from error


@router.post("/review-xlsx-money-selection")
async def xlsx_money_selection_endpoint(
    request: Request,
    response: Response,
    selection: Annotated[str, Form()],
    assignments: Annotated[str, Form()] = "[]",
    selected_types: Annotated[str | None, Form()] = None,
    analysis_id: Annotated[str | None, Form()] = None,
    file: Annotated[UploadFile | None, File()] = None,
    session_id: Annotated[str | None, Form()] = None,
) -> dict[str, object]:
    response.headers["Cache-Control"] = "no-store"
    chosen = await _selected_types("xlsx", selected_types, request)
    source = await _review_source(file, session_id, "xlsx")
    axis = _parse_xlsx_assignments(assignments)
    try:
        target = ManualMoneySelection.model_validate_json(selection)
        return await _document_work("xlsx", lambda: locate_xlsx_manual_money(source, target, axis, chosen, analysis_id))
    except ExecutorBusyError as error:
        raise _busy() from error
    except (ValueError, KeyError) as error:
        detail = "Не удалось добавить сумму. Проверьте ячейку, границы и выбранные типы."
        if isinstance(error, ManualMoneySelectionError):
            detail = str(error)
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail) from error


@router.post("/xlsx-money-impact")
async def xlsx_money_impact_endpoint(
    request: Request,
    decisions: Annotated[str, Form(description="JSON legacy review decisions")],
    money_review: Annotated[str, Form(description="Source-bound monetary decisions")],
    include_amounts: Annotated[bool, Form(description="Explicitly enable monetary changes")] = False,
    assignments: Annotated[str, Form()] = "[]",
    file: Annotated[UploadFile | None, File()] = None,
    session_id: Annotated[str | None, Form()] = None,
    selected_types: Annotated[str | None, Form()] = None,
    analysis_id: Annotated[str | None, Form()] = None,
) -> dict[str, object]:
    """Return a dependency report without publishing a workbook or recovery keys."""
    chosen = await _selected_types("xlsx", selected_types, request)
    source = await _review_source(file, session_id, "xlsx")
    axis_assignments = _parse_xlsx_assignments(assignments)
    amounts = _parse_xlsx_money_review(
        money_review, enabled=("amount" in chosen if chosen is not None else include_amounts)
    )
    try:
        payload = json.loads(decisions)
        if not isinstance(payload, list):
            raise TypeError("Invalid decisions")  # noqa: TRY301 - safe envelope below
        return await _document_work(
            "xlsx",
            lambda: xlsx_money_export_impact(
                source,
                payload,
                get_masker(),
                axis_assignments,
                money_review=amounts,
                selected_types=chosen,
                analysis_id=analysis_id,
            ),
        )
    except (XlsxMoneyDecisionError, ReviewTypesError) as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error
    except ExecutorBusyError as error:
        raise _busy() from error
    except ApiError:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Не удалось проверить источник и решения для отчёта Excel.",
        ) from error


@router.post("/apply-xlsx-review")
async def apply_xlsx_review_endpoint(
    request: Request,
    decisions: Annotated[str, Form(description="JSON review decisions")],
    assignments: Annotated[str, Form(description="JSON row and column assignments")] = "[]",
    money_review: Annotated[str, Form(description="Opt-in source-bound monetary decisions")] = "",
    include_amounts: Annotated[bool, Form(description="Explicitly enable monetary changes")] = False,
    preview: Annotated[bool, Form(description="Return preview markers and keys without creating a workbook")] = False,
    file: Annotated[UploadFile | None, File(description="Original XLSX file")] = None,
    session_id: Annotated[str | None, Form()] = None,
    filename: Annotated[str, Form()] = "document.xlsx",
    selected_types: Annotated[str | None, Form()] = None,
    analysis_id: Annotated[str | None, Form()] = None,
) -> Response:
    """Apply accepted workbook proposals and return masked XLSX + keys archive."""
    try:
        payload = json.loads(decisions)
    except (TypeError, ValueError, json.JSONDecodeError) as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Некорректные решения рецензирования."
        ) from error
    if not isinstance(payload, list):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Некорректные решения рецензирования."
        )
    chosen = await _selected_types("xlsx", selected_types, request)
    source = await _review_source(file, session_id, "xlsx")
    if not source:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
    if not session_id and len(source) > get_settings().max_upload_mb * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Файл Excel превышает допустимый размер."
        )
    axis_assignments = _parse_xlsx_assignments(assignments)
    amount_decisions = _parse_xlsx_money_review(
        money_review, enabled=("amount" in chosen if chosen is not None else include_amounts)
    )
    try:
        if preview:
            result = await _document_work(
                "xlsx",
                lambda: preview_xlsx_in_memory(
                    source,
                    payload,
                    get_masker(),
                    axis_assignments,
                    money_review=amount_decisions,
                    selected_types=chosen,
                    analysis_id=analysis_id,
                ),
            )
            return JSONResponse(result, headers={"Cache-Control": "no-store"})
        masked, keys, entities = await _document_work(
            "xlsx",
            lambda: apply_xlsx_review_in_memory(
                source,
                payload,
                get_masker(),
                axis_assignments,
                money_review=amount_decisions,
                selected_types=chosen,
                analysis_id=analysis_id,
            ),
        )
    except (MoneySafetyError, XlsxMoneyDecisionError, ReviewTypesError) as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error
    except ExecutorBusyError as error:
        raise _busy() from error
    except ApiError:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Не удалось применить решения Excel."
        ) from error
    base = Path(filename if session_id else (file.filename if file and file.filename else filename)).stem
    ruleset, digest, namespace = _manifest_ctx()
    manifest = build_mask_manifest(
        source_bytes=source,
        document_name=f"{base} (замаскированный).xlsx",
        keys_name=f"{base} (ключи демаскировки).yaml",
        entities=entities,
        coverage={
            "processed_parts": ["xl/worksheets"],
            "unprocessed_text_parts": [],
            "rejected_parts": [],
            "raster_image_ocr": "not_supported",
            "cell_matches": len(entities),
        },
        cache_hit=False,
        namespace_version=namespace,
        masking_ruleset_version=ruleset,
        exception_config_digest=digest,
    )
    archive = await _document_io("xlsx", mask_xlsx_archive, masked, keys.to_yaml(), base, manifest)
    return Response(
        content=archive, media_type=_ZIP_CONTENT_TYPE, headers=_download_headers(f"{base} (замаскированный).zip")
    )


@router.post("/preview-xlsx-review")
async def preview_xlsx_review_endpoint(
    request: Request,
    decisions: Annotated[str, Form(description="JSON review decisions")],
    assignments: Annotated[str, Form(description="JSON row and column assignments")] = "[]",
    money_review: Annotated[str, Form(description="Opt-in source-bound monetary decisions")] = "",
    include_amounts: Annotated[bool, Form(description="Explicitly enable monetary changes")] = False,
    masked: Annotated[bool, Form(description="Show accepted and pending values as masked")] = False,
    decorate: Annotated[bool, Form(description="Add preview-only cell borders")] = True,
    file: Annotated[UploadFile | None, File(description="Original XLSX file")] = None,
    session_id: Annotated[str | None, Form()] = None,
    selected_types: Annotated[str | None, Form()] = None,
    analysis_id: Annotated[str | None, Form()] = None,
) -> Response:
    """Return a non-exportable workbook copy for the browser's XLSX renderer."""
    try:
        payload = json.loads(decisions)
    except (TypeError, ValueError, json.JSONDecodeError) as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Некорректные решения рецензирования."
        ) from error
    if not isinstance(payload, list):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Некорректные решения рецензирования."
        )
    chosen = await _selected_types("xlsx", selected_types, request)
    source = await _review_source(file, session_id, "xlsx")
    if not source:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
    if not session_id and len(source) > get_settings().max_upload_mb * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Файл Excel превышает допустимый размер."
        )
    axis_assignments = _parse_xlsx_assignments(assignments)
    amount_decisions = _parse_xlsx_money_review(
        money_review, enabled=("amount" in chosen if chosen is not None else include_amounts)
    )
    try:
        preview = await _document_work(
            "xlsx",
            lambda: review_xlsx_preview_in_memory(
                source,
                payload,
                get_masker(),
                axis_assignments,
                masked=masked,
                decorate=decorate,
                money_review=amount_decisions,
                selected_types=chosen,
                analysis_id=analysis_id,
            ),
        )
    except ExecutorBusyError as error:
        raise _busy() from error
    except ApiError:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Не удалось подготовить предпросмотр Excel."
        ) from error
    return Response(content=preview, media_type=_XLSX_CONTENT_TYPE, headers={"Cache-Control": "no-store"})


def _ascii_attachment_name(name: str) -> str:
    """Fallback filename for `filename=` (must be ASCII/latin-1 safe)."""
    ascii_name = re.sub(r"[^A-Za-z0-9_.()-]", "_", name)
    return ascii_name or "masked.docx"


def _content_disposition(download_name: str) -> str:
    """RFC 5987 attachment header (ASCII fallback + UTF-8 name for Cyrillic)."""
    return f"attachment; filename=\"{_ascii_attachment_name(download_name)}\"; filename*=UTF-8''{quote(download_name)}"


def _download_headers(download_name: str) -> dict[str, str]:
    """Transport-only headers: semantic metadata lives in `manifest.json` (§7.3)."""
    return {
        "Content-Disposition": _content_disposition(download_name),
        "Content-Type": _ZIP_CONTENT_TYPE,
        "Cache-Control": "no-store",
    }


def _manifest_ctx() -> tuple[int, str, int]:
    """Version/digest fields shared by sync and job manifests."""
    settings = get_settings()
    return (
        settings.masking_ruleset_version,
        get_config().digest,
        settings.cache_namespace_version,
    )


def _cache_key(kind: str, *, input_bytes: bytes, keys_bytes: bytes | None, filename: str) -> str:
    """Versioned HMAC key for a fully validated synchronous operation."""
    return build_cache_key(
        get_settings(),
        fingerprint_for(kind, input_bytes=input_bytes, keys_bytes=keys_bytes, filename=filename),
    )


def _cache_get(key: str) -> bytes | None:
    """Cache hit is only served after input validation (§4.5)."""
    return result_cache().get(key)


def _cache_put(key: str, data: bytes) -> None:
    """Populate only after a fully successful computation."""
    result_cache().put(key, data)


# §10: DB/Valkey/ZIP/XML/filesystem work must not run on the ASGI event loop.
# These thin wrappers push every short blocking call onto the dedicated IO pool.
async def _cache_get_async(key: str) -> bytes | None:
    return await run_blocking(_cache_get, key)


async def _cache_put_async(key: str, data: bytes) -> None:
    await run_blocking(_cache_put, key, data)


async def _cache_file_async(key: str, archive: bytes, headers: dict[str, str]) -> None:
    """Pack (base64/JSON) + store the ZIP off the event loop (§10)."""

    def pack_and_put() -> None:
        _cache_put(key, _pack_file_result(archive, headers))

    await run_blocking(pack_and_put)


async def _invalidate_async(key: str) -> None:
    def invalidate() -> None:
        result_cache().invalidate(key)

    await run_blocking(invalidate)


async def _validate_docx_async(source: bytes) -> None:
    await _document_io("docx", validate_docx_package, source, upload_limits())


async def _count_paragraphs_async(source: bytes) -> int:
    return await _document_io("docx", count_docx_paragraphs, source)


async def _job_overflow_async(
    kind: JobKind,
    *,
    input_bytes: bytes,
    keys_bytes: bytes | None,
    filename: str,
) -> JSONResponse:
    """Enqueue off the event loop (DB + staged artifact writes)."""
    try:
        accepted = await run_blocking(
            enqueue,
            kind,
            input_bytes=input_bytes,
            keys_bytes=keys_bytes,
            filename=filename,
        )
    except JobQueueFullError as error:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(error)) from error
    return JSONResponse(status_code=status.HTTP_202_ACCEPTED, content=accepted.model_dump())


def _pack_file_result(archive: bytes, headers: dict[str, str]) -> bytes:
    """Cache the ZIP plus its non-semantic response headers as one artifact."""
    return canonical_json(
        {
            "archive_b64": base64.b64encode(archive).decode("ascii"),
            "headers": headers,
        }
    ).encode("utf-8")


def _unpack_file_result(cached: bytes) -> tuple[bytes, dict[str, str]] | None:
    try:
        payload = json.loads(cached)
        return base64.b64decode(payload["archive_b64"]), dict(payload["headers"])
    except Exception:
        return None


def _build_mask_archive(
    *,
    source: bytes,
    masked_bytes: bytes,
    keys_yaml: str,
    entities: list[MaskedEntity | dict[str, object]],
    coverage: CoverageReport,
    base: str,
) -> tuple[bytes, dict[str, str]]:
    """Sync helper: build manifest + ZIP off the event loop (§10)."""
    document_name = f"{base} (замаскированный).docx"
    keys_name = f"{base} (ключи демаскировки).yaml"
    ruleset, digest, namespace = _manifest_ctx()
    manifest = build_mask_manifest(
        source_bytes=source,
        document_name=document_name,
        keys_name=keys_name,
        entities=[entity.model_dump() if isinstance(entity, MaskedEntity) else entity for entity in entities],
        coverage=coverage.as_manifest(),
        cache_hit=False,
        namespace_version=namespace,
        masking_ruleset_version=ruleset,
        exception_config_digest=digest,
    )
    archive = mask_archive(masked_bytes, keys_yaml, base, manifest)
    return archive, _download_headers(f"{base} (замаскированный).zip")


@router.post("/review-file")
async def review_file_endpoint(
    request: Request,
    file: Annotated[UploadFile | None, File(description="DOCX file to review")] = None,
    include_amounts: Annotated[bool, Form()] = False,
    session_id: Annotated[str | None, Form()] = None,
    filename: Annotated[str, Form()] = "document.docx",
    selected_types: Annotated[str | None, Form()] = None,
    profile_snapshot: Annotated[str | None, Form()] = None,
) -> Any:  # noqa: ANN401 - synchronous proposal list or durable job acceptance
    """Detect review candidates with stable OPC/text-node positions; do not modify the source."""
    chosen = await _selected_types("docx", selected_types, request)
    try:
        profile = await run_blocking(parse_snapshot, profile_snapshot, "docx", chosen)
    except ReviewTypesError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    source = await _review_source(file, session_id, "docx")
    if not source:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
    if not session_id:
        try:
            await _validate_docx_async(source)
        except DocxValidationError as error:
            raise HTTPException(status_code=error.http_status, detail=str(error)) from error
    paragraph_count = await _count_paragraphs_async(source)
    if len(source) > get_settings().sync_max_docx_bytes or paragraph_count > get_settings().sync_max_docx_paragraphs:
        try:
            accepted = await run_blocking(
                enqueue_docx_review,
                input_bytes=source,
                filename=filename if session_id else (file.filename if file and file.filename else filename),
                include_amounts=include_amounts,
                paragraph_count=paragraph_count,
                selected_types=chosen,
                **({"profile_snapshot": profile} if profile is not None else {}),
            )
            return JSONResponse(status_code=status.HTTP_202_ACCEPTED, content=accepted.model_dump())
        except JobQueueFullError as error:
            raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(error)) from error
    try:
        proposals, _coverage = await _document_work(
            "docx",
            lambda: review_docx_in_memory(source, get_masker(), include_amounts=include_amounts, selected_types=chosen),
        )
    except ExecutorBusyError as error:
        raise _busy() from error
    except (OoxmlPackageError, ReviewTypesError) as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error
    if chosen is not None:
        context = await _document_work("docx", analysis_context, source, "docx", chosen)
        if profile is not None:
            context["profile_snapshot"] = profile
        return {"proposals": proposals, "analysis": context}
    return proposals


@router.post("/review-selection", response_model=ReviewProposal)
async def review_selection_endpoint(
    request: Request,
    container_text: Annotated[str, Form()],
    text: Annotated[str, Form()],
    start: Annotated[int, Form(ge=0)],
    end: Annotated[int, Form(gt=0)],
    label: Annotated[str, Form()],
    file: Annotated[UploadFile | None, File(description="Original DOCX file")] = None,
    part: Annotated[str | None, Form()] = None,
    container_index: Annotated[int | None, Form(ge=0)] = None,
    session_id: Annotated[str | None, Form()] = None,
    selected_types: Annotated[str | None, Form()] = None,
    analysis_id: Annotated[str | None, Form()] = None,
) -> dict[str, object]:
    """Resolve a user-added span against an exact source paragraph and OOXML nodes."""
    chosen = await _selected_types("docx", selected_types, request)
    source = await _review_source(file, session_id, "docx")
    if not source:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
    if not session_id:
        try:
            await _validate_docx_async(source)
        except DocxValidationError as error:
            raise HTTPException(status_code=error.http_status, detail=str(error)) from error
    try:
        return await _document_work(
            "docx",
            locate_docx_review_selection,
            source,
            container_text=container_text,
            text=text,
            start=start,
            end=end,
            label=label,
            part=part,
            container_index=container_index,
            selected_types=chosen,
            analysis_id=analysis_id,
        )
    except ExecutorBusyError as error:
        raise _busy() from error
    except (OoxmlPackageError, ValueError) as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error


@router.post("/review-search", response_model=list[ReviewProposal])
async def review_search_endpoint(
    request: Request,
    text: Annotated[str, Form(min_length=1, max_length=200)],
    label: Annotated[str, Form()],
    file: Annotated[UploadFile | None, File(description="Original DOCX file")] = None,
    session_id: Annotated[str | None, Form()] = None,
    selected_types: Annotated[str | None, Form()] = None,
    analysis_id: Annotated[str | None, Form()] = None,
) -> list[dict[str, object]]:
    """Find every case-insensitive occurrence with verified OOXML positions."""
    chosen = await _selected_types("docx", selected_types, request)
    source = await _review_source(file, session_id, "docx")
    if not source:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
    if not session_id:
        try:
            await _validate_docx_async(source)
        except DocxValidationError as error:
            raise HTTPException(status_code=error.http_status, detail=str(error)) from error
    try:
        return await _document_work(
            "docx",
            search_docx_review_text,
            source,
            text=text,
            label=label,
            selected_types=chosen,
            analysis_id=analysis_id,
        )
    except ExecutorBusyError as error:
        raise _busy() from error
    except (OoxmlPackageError, ValueError) as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error


@router.post("/search-xlsx", response_model=list[XlsxReviewSearchHit])
async def search_xlsx_endpoint(
    text: Annotated[str, Form(min_length=1, max_length=200)],
    file: Annotated[UploadFile | None, File(description="XLSX workbook to search")] = None,
    session_id: Annotated[str | None, Form()] = None,
) -> list[dict[str, object]]:
    """Find case-insensitive occurrences and return exact worksheet cell ranges."""
    source = await _review_source(file, session_id, "xlsx")
    if not source:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
    try:
        return await _document_work("xlsx", search_xlsx_review_in_memory, source, text=text)
    except ExecutorBusyError as error:
        raise _busy() from error
    except ValueError as error:
        detail = (
            "Слишком много совпадений. Уточните поисковый запрос."
            if str(error) == "Too many workbook search matches"
            else "Не удалось выполнить поиск в книге Excel."
        )
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail) from error
    except ApiError:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Не удалось выполнить поиск в книге Excel."
        ) from error


@router.post("/apply-review")
async def apply_review_endpoint(
    request: Request,
    decisions: Annotated[str, Form(description="Review decisions as JSON")],
    file: Annotated[UploadFile | None, File(description="Original DOCX file")] = None,
    session_id: Annotated[str | None, Form()] = None,
    filename: Annotated[str, Form()] = "document.docx",
    selected_types: Annotated[str | None, Form()] = None,
    analysis_id: Annotated[str | None, Form()] = None,
) -> Any:  # noqa: ANN401 - synchronous archive or durable job acceptance
    """Apply accepted decisions to a fresh source copy and return the legacy result archive."""
    try:
        parsed = TypeAdapter(list[ReviewDecision]).validate_json(decisions)
    except (ValidationError, ValueError) as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Список решений рецензирования некорректен."
        ) from error
    if len({item.id for item in parsed}) != len(parsed):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Список решений содержит дубликаты."
        )
    chosen = await _selected_types("docx", selected_types, request)
    source = await _review_source(file, session_id, "docx")
    if not source:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
    if not session_id:
        try:
            await _validate_docx_async(source)
        except DocxValidationError as error:
            raise HTTPException(status_code=error.http_status, detail=str(error)) from error
    if (
        len(source) > get_settings().sync_max_docx_bytes
        or await _count_paragraphs_async(source) > get_settings().sync_max_docx_paragraphs
    ):
        try:
            accepted = await run_blocking(
                enqueue_docx_review_apply,
                input_bytes=source,
                filename=filename if session_id else (file.filename if file else filename),
                decisions=json.dumps(
                    {
                        "decisions": [item.model_dump() for item in parsed],
                        "selected_types": chosen,
                        "analysis_id": analysis_id,
                    }
                    if chosen is not None
                    else [item.model_dump() for item in parsed],
                    ensure_ascii=False,
                ).encode("utf-8"),
            )
            return JSONResponse(status_code=status.HTTP_202_ACCEPTED, content=accepted.model_dump())
        except JobQueueFullError as error:
            raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(error)) from error
    payload = [item.model_dump() for item in parsed]
    try:
        masked_bytes, entities, keys, coverage = await _document_work(
            "docx",
            apply_docx_review_in_memory,
            source,
            payload,
            MaskKeys(),
            selected_types=chosen,
            analysis_id=analysis_id,
        )
    except ExecutorBusyError as error:
        raise _busy() from error
    except (OoxmlPackageError, ValueError) as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error
    base = Path(filename if session_id else (file.filename if file and file.filename else filename)).stem
    archive, headers = await _document_io(
        "docx",
        _build_mask_archive,
        source=source,
        masked_bytes=masked_bytes,
        keys_yaml=keys.to_yaml(),
        entities=entities,
        coverage=coverage,
        base=base,
    )
    return Response(content=archive, media_type=_ZIP_CONTENT_TYPE, headers=headers)


def _build_restore_archive(
    *,
    source: bytes,
    restored: bytes,
    unused: list[str],
    coverage: CoverageReport,
    base: str,
) -> tuple[bytes, dict[str, str]]:
    """Sync helper: build manifest + ZIP off the event loop (§10)."""
    document_name = f"{base} (демаскированный).docx"
    ruleset, digest, namespace = _manifest_ctx()
    manifest = build_unmask_manifest(
        source_bytes=source,
        document_name=document_name,
        unused_keys=unused,
        coverage=coverage.as_manifest(),
        cache_hit=False,
        namespace_version=namespace,
        masking_ruleset_version=ruleset,
        exception_config_digest=digest,
    )
    archive = restore_archive(restored, base, manifest)
    return archive, _download_headers(f"{base} (демаскированный).zip")


def _busy() -> HTTPException:
    """429 for the bounded synchronous executor."""
    return HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Сервер занят. Повторите позже.")


@router.post("/mask", response_model=MaskResponse)
async def mask_text_endpoint(request: MaskRequest) -> MaskResponse | JSONResponse:
    """Mask sensitive information in the given text."""
    if not request.text.strip():
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Текст пуст.")
    limit = get_settings().max_text_chars
    if len(request.text) > limit:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Текст больше допустимого ({limit} символов).",
        )
    input_bytes = request.text.encode("utf-8")
    if needs_job(text=request.text):
        return await _job_overflow_async(
            "mask_text",
            input_bytes=input_bytes,
            keys_bytes=None,
            filename="",
        )
    key = _cache_key("mask_text", input_bytes=input_bytes, keys_bytes=None, filename="")
    cached = await _cache_get_async(key)
    if cached is not None:
        try:
            return MaskResponse.model_validate_json(cached)
        except Exception:
            await _invalidate_async(key)
    try:
        masked, entities, keys = await _document_work("txt", mask_document, request)
    except ExecutorBusyError as error:
        raise _busy() from error
    response = MaskResponse(text=masked, stats=mask_stats(entities), keys=keys.to_yaml())
    await _cache_put_async(key, response.model_dump_json().encode("utf-8"))
    return response


@router.post("/mask-file")
async def mask_file_endpoint(
    file: Annotated[UploadFile, File(description="DOCX or XLSX file to mask")],
) -> Response:
    """Mask an uploaded DOCX or XLSX and return a ZIP of the result and keys."""
    if file.filename and file.filename.lower().endswith(".xlsx"):
        source = await file.read(get_settings().max_upload_mb * 1024 * 1024 + 1)
        if not source:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
        if len(source) > get_settings().max_upload_mb * 1024 * 1024:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Файл Excel превышает допустимый размер."
            )
        try:
            masked, keys, entities = await _document_work("xlsx", lambda: mask_xlsx_in_memory(source, get_masker()))
        except ExecutorBusyError as error:
            raise _busy() from error
        except ApiError:
            raise
        except Exception as error:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Не удалось обработать книгу Excel.",
            ) from error
        base = Path(file.filename).stem
        ruleset, digest, namespace = _manifest_ctx()
        manifest = build_mask_manifest(
            source_bytes=source,
            document_name=f"{base} (замаскированный).xlsx",
            keys_name=f"{base} (ключи демаскировки).yaml",
            entities=entities,
            coverage={
                "processed_parts": ["xl/worksheets"],
                "unprocessed_text_parts": [],
                "rejected_parts": [],
                "raster_image_ocr": "not_supported",
                "cell_matches": len(entities),
            },
            cache_hit=False,
            namespace_version=namespace,
            masking_ruleset_version=ruleset,
            exception_config_digest=digest,
        )
        archive = await _document_io("xlsx", mask_xlsx_archive, masked, keys.to_yaml(), base, manifest)
        return Response(
            content=archive, media_type=_ZIP_CONTENT_TYPE, headers=_download_headers(f"{base} (замаскированный).zip")
        )
    if not file.filename or not file.filename.lower().endswith(".docx"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Файл должен иметь расширение .docx.",
        )

    source = await file.read()
    if not source:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
    # §10: validate package structure and the hard byte limit BEFORE any
    # paragraph-count heuristic; if size already exceeds the sync threshold,
    # never decompress word/document.xml just to decide it should be a job.
    if len(source) > get_settings().sync_max_docx_bytes:
        return await _job_overflow_async(
            "mask_file",
            input_bytes=source,
            keys_bytes=None,
            filename=file.filename,
        )
    if needs_job(data=source, paragraph_count=await _count_paragraphs_async(source)):
        return await _job_overflow_async(
            "mask_file",
            input_bytes=source,
            keys_bytes=None,
            filename=file.filename,
        )

    # Validate the package BEFORE a cache lookup (§4.5: a hit must not bypass
    # input/security validation).
    try:
        await _validate_docx_async(source)
    except DocxValidationError as error:
        raise HTTPException(status_code=error.http_status, detail=str(error)) from error
    key = _cache_key("mask_file", input_bytes=source, keys_bytes=None, filename=file.filename)
    cached = await _cache_get_async(key)
    if cached is not None:
        unpacked = _unpack_file_result(cached)
        if unpacked is not None:
            archive, headers = unpacked
            return Response(content=archive, media_type=_ZIP_CONTENT_TYPE, headers=headers)
        await _invalidate_async(key)

    def _mask_file() -> tuple[bytes, list[MaskedEntity], MaskKeys, CoverageReport]:
        return mask_docx_in_memory(source, get_masker())

    try:
        masked_bytes, entities, keys, coverage = await _document_work("docx", _mask_file)
    except ExecutorBusyError as error:
        raise _busy() from error
    except (OoxmlPackageError, VariantKeysError, CoreMetadataError) as error:
        # Strict blocking error for genuinely unprocessable content (§6.5).
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error

    base = Path(file.filename).stem
    archive, headers = await _document_io(
        "docx",
        _build_mask_archive,
        source=source,
        masked_bytes=masked_bytes,
        keys_yaml=keys.to_yaml(),
        entities=entities,
        coverage=coverage,
        base=base,
    )
    await _cache_file_async(key, archive, headers)
    return Response(content=archive, media_type=_ZIP_CONTENT_TYPE, headers=headers)


@router.post("/unmask", response_model=UnmaskResponse)
async def unmask_text_endpoint(request: UnmaskRequest) -> UnmaskResponse | JSONResponse:
    """Restore a masked text from its demasking keys."""
    if not request.text.strip():
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Текст пуст.")
    settings = get_settings()
    if len(request.keys) > settings.max_keys_chars:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Ключи больше допустимых ({settings.max_keys_chars} символов).",
        )
    try:
        await run_blocking(validate_keys_yaml, request.keys)
    except KeysValidationError as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error
    input_bytes = request.text.encode("utf-8")
    keys_bytes = request.keys.encode("utf-8")
    if needs_job(text=request.text):
        return await _job_overflow_async(
            "unmask_text",
            input_bytes=input_bytes,
            keys_bytes=keys_bytes,
            filename="",
        )
    key = _cache_key("unmask_text", input_bytes=input_bytes, keys_bytes=keys_bytes, filename="")
    cached = await _cache_get_async(key)
    if cached is not None:
        try:
            return UnmaskResponse.model_validate_json(cached)
        except Exception:
            await _invalidate_async(key)
    try:
        restored = await _document_work("txt", unmask_document, request)
    except ExecutorBusyError as error:
        raise _busy() from error
    except KeysValidationError as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error
    response = UnmaskResponse(text=restored)
    await _cache_put_async(key, response.model_dump_json().encode("utf-8"))
    return response


@router.post("/unmask-file")
async def unmask_file_endpoint(
    file: Annotated[UploadFile, File(description="Masked DOCX or XLSX file to restore")],
    keys: Annotated[str, Form(description="Demasking keys as YAML")],
) -> Response:
    """Restore a masked DOCX or XLSX with its keys and return a ZIP."""
    if file.filename and file.filename.lower().endswith(".xlsx"):
        settings = get_settings()
        if len(keys) > settings.max_keys_chars:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"Ключи больше допустимых ({settings.max_keys_chars} символов).",
            )
        source = await file.read(settings.max_upload_mb * 1024 * 1024 + 1)
        if not source:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
        if len(source) > settings.max_upload_mb * 1024 * 1024:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Файл Excel превышает допустимый размер."
            )
        try:
            placeholders = await run_blocking(placeholders_from_document, await run_blocking(validate_keys_yaml, keys))
            restored = await _document_work("xlsx", unmask_xlsx_in_memory, source, placeholders, keys_yaml=keys)
        except ExecutorBusyError as error:
            raise _busy() from error
        except KeysValidationError as error:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error
        except (MoneyRecoveryError, VariantKeysError, CoreMetadataError) as error:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error
        except ApiError:
            raise
        except Exception as error:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Не удалось восстановить книгу Excel."
            ) from error
        base = Path(file.filename).stem.removesuffix(" (замаскированный)")
        ruleset, digest, namespace = _manifest_ctx()
        manifest = build_unmask_manifest(
            source_bytes=source,
            document_name=f"{base} (демаскированный).xlsx",
            unused_keys=[],
            coverage={
                "processed_parts": ["xl/worksheets"],
                "unprocessed_text_parts": [],
                "rejected_parts": [],
                "raster_image_ocr": "not_supported",
            },
            cache_hit=False,
            namespace_version=namespace,
            masking_ruleset_version=ruleset,
            exception_config_digest=digest,
        )
        archive = await _document_io("xlsx", restore_xlsx_archive, restored, base, manifest)
        return Response(
            content=archive, media_type=_ZIP_CONTENT_TYPE, headers=_download_headers(f"{base} (демаскированный).zip")
        )
    if not file.filename or not file.filename.lower().endswith(".docx"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Файл должен иметь расширение .docx.",
        )

    settings = get_settings()
    if len(keys) > settings.max_keys_chars:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Ключи больше допустимых ({settings.max_keys_chars} символов).",
        )

    source = await file.read()
    if not source:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Файл пуст.")
    # §10: hard byte limit before any ZIP/XML paragraph-count heuristic.
    if len(source) > get_settings().sync_max_docx_bytes:
        return await _job_overflow_async(
            "unmask_file",
            input_bytes=source,
            keys_bytes=keys.encode("utf-8"),
            filename=file.filename,
        )
    if needs_job(data=source, paragraph_count=await _count_paragraphs_async(source)):
        return await _job_overflow_async(
            "unmask_file",
            input_bytes=source,
            keys_bytes=keys.encode("utf-8"),
            filename=file.filename,
        )

    try:
        placeholders = await run_blocking(placeholders_from_document, await run_blocking(validate_keys_yaml, keys))
    except KeysValidationError as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error
    try:
        await _validate_docx_async(source)
    except DocxValidationError as error:
        raise HTTPException(status_code=error.http_status, detail=str(error)) from error

    keys_bytes = keys.encode("utf-8")
    key = _cache_key("unmask_file", input_bytes=source, keys_bytes=keys_bytes, filename=file.filename)
    cached = await _cache_get_async(key)
    if cached is not None:
        unpacked = _unpack_file_result(cached)
        if unpacked is not None:
            archive, headers = unpacked
            return Response(content=archive, media_type=_ZIP_CONTENT_TYPE, headers=headers)
        await _invalidate_async(key)

    def _unmask_file() -> tuple[bytes, list[str], CoverageReport]:
        return unmask_docx_in_memory(source, placeholders, keys_yaml=keys)

    try:
        restored, unused, coverage = await _document_work("docx", _unmask_file)
    except ExecutorBusyError as error:
        raise _busy() from error
    except (OoxmlPackageError, VariantKeysError, CoreMetadataError) as error:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error)) from error

    base = Path(file.filename).stem.removesuffix(" (замаскированный)")
    archive, headers = await _document_io(
        "docx",
        _build_restore_archive,
        source=source,
        restored=restored,
        unused=unused,
        coverage=coverage,
        base=base,
    )
    await _cache_file_async(key, archive, headers)
    return Response(content=archive, media_type=_ZIP_CONTENT_TYPE, headers=headers)
