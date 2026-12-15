"""
Execute one job's operation over its spool artifacts (ADR-0002).

This is the single place that reuses the existing masking services for the
worker: no detection logic is duplicated, and the sync endpoints keep their
thin orchestration. Each call runs in a worker thread; the masker itself is a
process-wide cached singleton built from one immutable config snapshot.
"""

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

from pydantic import TypeAdapter

from src.config import get_settings
from src.masking.config import get_config
from src.masking.core_metadata import CoreMetadataError
from src.masking.docx_service import (
    apply_docx_review_in_memory,
    mask_docx_in_memory,
    review_docx_in_memory,
    unmask_docx_in_memory,
)
from src.masking.docx_validation import upload_limits, validate_docx_package
from src.masking.mapping import MaskKeys, placeholders_from_document, validate_keys_yaml
from src.masking.ooxml.manifest import (
    MANIFEST_NAME,
    build_mask_manifest,
    build_unmask_manifest,
)
from src.masking.profiles import parse_snapshot
from src.masking.review_types import analysis_context
from src.masking.review_types import selected_types as validate_selected_types
from src.masking.rule_based import get_masker
from src.masking.schemas import MaskRequest, ReviewDecision, UnmaskRequest, XlsxReviewAssignment
from src.masking.service import mask_document, mask_stats, unmask_document
from src.masking.variant_keys import VariantKeysError
from src.masking.xlsx_service import review_xlsx_in_memory
from src.private_workspace import private_workspace

from .models import JobPhase
from .storage import ArtifactStore


def _manifest_ctx() -> dict[str, Any]:
    """Version/digest fields shared by sync and job manifests (§7.2)."""
    settings = get_settings()
    return {
        "masking_ruleset_version": settings.masking_ruleset_version,
        "exception_config_digest": get_config().digest,
        "namespace_version": settings.cache_namespace_version,
    }


class JobExecutionError(Exception):
    """A safe, classified failure (no input values in the message)."""

    def __init__(self, code: str, *, retryable: bool = False) -> None:
        super().__init__(code)
        self.code = code
        self.retryable = retryable


def execute(
    store: ArtifactStore,
    job_id: str,
    *,
    progress: Callable[[JobPhase, int], None],
    checkpoint: Callable[[], None] | None = None,
    processing_policy: dict[str, str | int] | None = None,
) -> dict[str, bytes]:
    """
    Run the operation for `job_id` and return the result-archive entries.

    `progress` reports a fenced phase/progress; `checkpoint` is a cooperative
    cancellation hook called before each expensive stage (§3.7). Every failure
    is raised as a safe `JobExecutionError` — no input values, keys or
    exception text are persisted or logged.
    """
    check = checkpoint or (lambda: None)

    def safe_read(suffix: str) -> bytes:
        check()
        try:
            return store.read(job_id, suffix)
        except Exception as error:
            raise JobExecutionError("artifact_io", retryable=True) from error

    kind = safe_read("kind").decode("utf-8")
    if processing_policy is not None:
        from src.processing_profiles import load

        try:
            policy = load(processing_policy)
        except ValueError as error:
            raise JobExecutionError("invalid_processing_policy") from error
    else:
        policy = None
    if kind in ("office_review", "office_confirm", "restore_original", "office_batch"):
        from src.office.jobs import execute as execute_office

        return execute_office(store, job_id, progress=progress, checkpoint=check, policy=policy)
    if kind in ("apply_pdf", "restore_pdf"):
        from src.pdf_ocr.recovery_jobs import execute as execute_pdf_recovery

        return execute_pdf_recovery(store, job_id, progress=progress, checkpoint=check, policy=policy)
    if kind == "review_pdf_docx":
        from src.pdf_to_docx.jobs import execute as execute_pdf_docx

        return execute_pdf_docx(store, job_id, progress=progress, checkpoint=check)

    if kind == "review_pdf":
        from src.pdf_ocr.isolated import run
        from src.pdf_ocr.limits import MAX_ARTIFACT_BYTES, PdfReviewError

        with private_workspace(store.path_for(job_id, "input").parent, ".pdf-review-") as temp:
            folder = Path(temp)
            (folder / "options.json").write_bytes(safe_read("keys"))
            try:
                run(
                    "analyze",
                    folder,
                    source=store.path_for(job_id, "input"),
                    progress=lambda value: progress("detection", value),
                    checkpoint=check,
                    policy=policy,
                )
            except PdfReviewError as error:
                raise JobExecutionError(error.code, retryable=error.code == "pdf_busy") from error
            files = [p for p in folder.iterdir() if p.name == "review.json" or p.name.endswith(".png")]
            if sum(p.stat().st_size for p in files) > MAX_ARTIFACT_BYTES:
                raise JobExecutionError("pdf_artifact_limit")
            check()
            progress("archive", 95)
            return {p.name: p.read_bytes() for p in files}

    masker = get_masker()

    progress("validation", 10)

    if kind == "mask_text":
        text = safe_read("input").decode("utf-8")
        request = MaskRequest(text=text)
        masked, entities, keys = mask_document(request)
        check()
        progress("detection", 60)
        progress("rewrite", 85)
        payload: dict[str, Any] = {
            "text": masked,
            "keys": keys.to_yaml(),
            "stats": mask_stats(entities).model_dump(),
        }
        progress("archive", 95)
        return {"result.json": json.dumps(payload, ensure_ascii=False).encode("utf-8")}

    if kind == "unmask_text":
        text = safe_read("input").decode("utf-8")
        keys_yaml = safe_read("keys").decode("utf-8")
        try:
            validate_keys_yaml(keys_yaml)
        except Exception as error:
            raise JobExecutionError("invalid_keys") from error
        request = UnmaskRequest(text=text, keys=keys_yaml)
        restored = unmask_document(request)
        check()
        progress("rewrite", 85)
        return {"result.json": json.dumps({"text": restored}, ensure_ascii=False).encode("utf-8")}

    if kind == "mask_file":
        data = safe_read("input")
        try:
            validate_docx_package(data, upload_limits())
        except Exception as error:
            raise JobExecutionError("invalid_package") from error
        check()
        progress("detection", 40)
        masked_bytes, entities, keys, coverage = mask_docx_in_memory(data, masker)
        check()
        progress("rewrite", 80)
        name = safe_read("name").decode("utf-8") or "document.docx"
        base = Path(name).stem
        document_name = f"{base} (замаскированный).docx"
        keys_name = f"{base} (ключи демаскировки).yaml"
        ctx = _manifest_ctx()
        manifest = build_mask_manifest(
            source_bytes=data,
            document_name=document_name,
            keys_name=keys_name,
            entities=[entity.model_dump() for entity in entities],
            coverage=coverage.as_manifest(),
            cache_hit=False,
            namespace_version=ctx["namespace_version"],
            masking_ruleset_version=ctx["masking_ruleset_version"],
            exception_config_digest=ctx["exception_config_digest"],
        )
        progress("archive", 95)
        return {
            document_name: masked_bytes,
            keys_name: keys.to_yaml().encode("utf-8"),
            MANIFEST_NAME: json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
        }

    if kind == "review_docx":
        data = safe_read("input")
        try:
            validate_docx_package(data, upload_limits())
        except Exception as error:
            raise JobExecutionError("invalid_package") from error
        check()
        review_options = safe_read("keys").decode("ascii")
        try:
            parsed_options = json.loads(review_options)
        except json.JSONDecodeError:
            # Compatibility for review jobs enqueued before progress metadata.
            parsed_options = {"include_amounts": review_options == "True", "paragraph_count": 0}
        include_amounts = bool(parsed_options.get("include_amounts", False))
        paragraph_count = int(parsed_options.get("paragraph_count", 0))
        labels = (
            validate_selected_types("docx", parsed_options["selected_types"])
            if parsed_options.get("selected_types") is not None
            else None
        )
        proposals, _coverage = review_docx_in_memory(
            data,
            masker,
            include_amounts=include_amounts,
            selected_types=labels,
            paragraph_count=paragraph_count,
            progress=lambda value: progress("detection", 20 + int(value * 0.7)),
        )
        check()
        progress("archive", 95)
        payload = (
            {"proposals": proposals, "analysis": analysis_context(data, "docx", labels)}
            if labels is not None
            else proposals
        )
        profile = parsed_options.get("profile_snapshot")
        if profile is not None and isinstance(payload, dict):
            analysis = payload.get("analysis")
            validated = parse_snapshot(json.dumps(profile), "docx", labels)
            if isinstance(analysis, dict) and validated is not None:
                analysis["profile_snapshot"] = validated
        return {"review.json": json.dumps(payload, ensure_ascii=False).encode("utf-8")}

    if kind == "apply_review":
        data = safe_read("input")
        try:
            validate_docx_package(data, upload_limits())
            metadata = json.loads(safe_read("keys"))
            labels = validate_selected_types("docx", metadata["selected_types"]) if isinstance(metadata, dict) else None
            analysis_id = metadata.get("analysis_id") if isinstance(metadata, dict) else None
            decisions = [
                item.model_dump()
                for item in TypeAdapter(list[ReviewDecision]).validate_python(
                    metadata["decisions"] if isinstance(metadata, dict) else metadata
                )
            ]
        except Exception as error:
            raise JobExecutionError("invalid_input") from error
        check()
        progress("rewrite", 60)
        try:
            masked_bytes, entities, keys, coverage = apply_docx_review_in_memory(
                data, decisions, MaskKeys(), selected_types=labels, analysis_id=analysis_id
            )
        except Exception as error:
            raise JobExecutionError("invalid_input") from error
        check()
        name = safe_read("name").decode("utf-8") or "document.docx"
        base = Path(name).stem
        ctx = _manifest_ctx()
        document_name = f"{base} (замаскированный).docx"
        keys_name = f"{base} (ключи демаскировки).yaml"
        manifest = build_mask_manifest(
            source_bytes=data,
            document_name=document_name,
            keys_name=keys_name,
            entities=entities,
            coverage=coverage.as_manifest(),
            cache_hit=False,
            namespace_version=ctx["namespace_version"],
            masking_ruleset_version=ctx["masking_ruleset_version"],
            exception_config_digest=ctx["exception_config_digest"],
        )
        progress("archive", 95)
        return {
            document_name: masked_bytes,
            keys_name: keys.to_yaml().encode("utf-8"),
            MANIFEST_NAME: json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
        }

    if kind == "review_xlsx":
        data = safe_read("input")
        profile = None
        try:
            metadata = json.loads(safe_read("keys"))
            # Retain queued jobs from before the optional-money setting.
            include_amounts = True
            labels = None
            if isinstance(metadata, dict):
                labels = (
                    validate_selected_types("xlsx", metadata["selected_types"])
                    if metadata.get("selected_types") is not None
                    else None
                )
                profile = (
                    parse_snapshot(json.dumps(metadata["profile_snapshot"]), "xlsx", labels)
                    if metadata.get("profile_snapshot") is not None
                    else None
                )
                include_amounts = metadata["include_amounts"]
                if type(include_amounts) is not bool:
                    raise ValueError("Invalid review option")  # noqa: TRY301 - classified below
                metadata = metadata["assignments"]
            assignments = TypeAdapter(list[XlsxReviewAssignment]).validate_python(metadata)
        except Exception as error:
            raise JobExecutionError("invalid_input") from error
        check()
        progress("validation", 5)
        try:
            result = review_xlsx_in_memory(
                data,
                masker,
                assignments,
                progress=lambda value: progress("detection", 20 + int(value * 0.7)),
                include_amounts=include_amounts,
                selected_types=labels,
            )
        except Exception as error:
            raise JobExecutionError("invalid_package") from error
        if profile is not None:
            analysis = result.get("analysis")
            if isinstance(analysis, dict):
                analysis["profile_snapshot"] = profile
        check()
        progress("archive", 95)
        return {"review.json": json.dumps(result, ensure_ascii=False).encode("utf-8")}

    if kind == "unmask_file":
        data = safe_read("input")
        try:
            validate_docx_package(data, upload_limits())
        except Exception as error:
            raise JobExecutionError("invalid_package") from error
        keys_yaml = safe_read("keys").decode("utf-8")
        try:
            placeholders = placeholders_from_document(validate_keys_yaml(keys_yaml))
        except Exception as error:
            raise JobExecutionError("invalid_keys") from error
        check()
        progress("detection", 40)
        try:
            restored, unused, coverage = unmask_docx_in_memory(data, placeholders, keys_yaml=keys_yaml)
        except (CoreMetadataError, VariantKeysError) as error:
            raise JobExecutionError("invalid_keys") from error
        check()
        progress("rewrite", 80)
        name = safe_read("name").decode("utf-8") or "document.docx"
        base = Path(name).stem.removesuffix(" (замаскированный)")
        document_name = f"{base} (демаскированный).docx"
        ctx = _manifest_ctx()
        manifest = build_unmask_manifest(
            source_bytes=data,
            document_name=document_name,
            unused_keys=unused,
            coverage=coverage.as_manifest(),
            cache_hit=False,
            namespace_version=ctx["namespace_version"],
            masking_ruleset_version=ctx["masking_ruleset_version"],
            exception_config_digest=ctx["exception_config_digest"],
        )
        progress("archive", 95)
        return {
            document_name: restored,
            MANIFEST_NAME: json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
        }

    raise JobExecutionError("unknown_kind")
