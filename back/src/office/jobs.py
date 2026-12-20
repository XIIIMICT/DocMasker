"""Private worker operations for owner-scoped Office reviews."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any, NoReturn

from src.jobs.dependencies import job_repository
from src.jobs.operations import JobExecutionError
from src.masking.profiles import checked_snapshot
from src.masking.review_types import analysis_context
from src.office.dependencies import office_repository, office_store
from src.office.errors import OfficeContentError
from src.office.recovery import seal_pair
from src.office.storage import digest
from src.office.version import engine_version

if TYPE_CHECKING:
    from collections.abc import Callable

    from src.jobs.models import JobPhase
    from src.jobs.storage import ArtifactStore

_LIMIT = 40 * 1024 * 1024


def _fail(code: str) -> NoReturn:
    raise JobExecutionError(code)


def encoded(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def execute(
    store: ArtifactStore,
    job_id: str,
    *,
    progress: Callable[[JobPhase, int], None],
    checkpoint: Callable[[], None],
) -> dict[str, bytes]:
    """Produce private artifacts. Publication is fenced separately by the review ledger."""
    try:
        job = job_repository().get(job_id)
        if job.kind not in {"office_review", "office_confirm"} or not job.owner_sub:
            _fail("invalid_configuration")
        options = json.loads(store.read(job_id, "keys"))
        if (
            not isinstance(options, dict)
            or set(options) != {"document_id", "revision", "token", "allow_no_matches"}
            or not isinstance(options["document_id"], str)
            or type(options["revision"]) is not int
            or not isinstance(options["token"], str)
            or type(options["allow_no_matches"]) is not bool
        ):
            _fail("invalid_configuration")
        repo, files = office_repository(), office_store()
        row = repo.get(options["document_id"], job.owner_sub)
        if str(row["operation_token"]) != options["token"] or row["revision"] != options["revision"]:
            _fail("invalid_configuration")
        doc_format = "xlsx" if row["kind"] in {"xlsx", "xlsm"} else "docx"
        selected = checked_snapshot(row["profile"], doc_format)
        labels = list(selected.attribute_ids)
        source = store.read(job_id, "input")
        if digest(source) != (row["source_sha256"] if job.kind == "office_review" else row["normalized_sha256"]):
            _fail("invalid_configuration")
        checkpoint()
        progress("validation", 10)

        if job.kind == "office_review":
            if row["kind"] in {"xlsx", "xlsm"}:
                from src.office import xlsx  # noqa: PLC0415 - avoid loading unused format handlers

                normalized = xlsx.inspect(source, expected_kind=row["kind"])["source"]
                review = xlsx.review(normalized, labels)
                extension = "xlsx"
            else:
                from src.office import docx  # noqa: PLC0415 - avoid loading unused format handlers

                if row["kind"] == "rtf":
                    from src.office.rtf_client import CONVERTER_VERSION, convert_rtf  # noqa: PLC0415 - RTF is optional

                    normalized = convert_rtf(source, checkpoint=checkpoint)
                    converter = CONVERTER_VERSION
                else:
                    normalized = docx.normalize_docx(source, strip_unbound_xml=True)
                    converter = "docx-safe-v1"
                review = docx.review(normalized, labels, allow_page_fields=True)
                review["converter"] = converter
                extension = "docx"
            if len(normalized) > _LIMIT:
                _fail("invalid_input")
            # Bind the complete validated profile, source and current rules to the analysis.
            review["analysis"] = analysis_context(normalized, doc_format, labels, selected.model_dump())
            review["engine"] = engine_version()
            checkpoint()
            progress("detection", 60)
            data = encoded(review)
            if len(data) > _LIMIT:
                _fail("invalid_input")
            progress("archive", 95)
            return {f"normalized.{extension}": normalized, "analysis.json": data}

        analysis_data = files.read(options["document_id"], row["analysis_artifact"], limit=_LIMIT)
        if digest(analysis_data) != row["analysis_sha256"]:
            _fail("invalid_configuration")
        review = json.loads(analysis_data)
        expected = analysis_context(source, doc_format, labels, selected.model_dump())
        if review["analysis"] != expected or row["engine_version"] != engine_version():
            _fail("invalid_configuration")
        decision_data = files.read(options["document_id"], f"decisions-{row['decisions_sha256']}.json", limit=_LIMIT)
        if digest(decision_data) != row["decisions_sha256"]:
            _fail("invalid_configuration")
        decisions: Any = json.loads(decision_data)
        if not isinstance(decisions, list):
            _fail("invalid_configuration")
        checkpoint()
        progress("rewrite", 60)
        if doc_format == "xlsx":
            from src.office import xlsx  # noqa: PLC0415 - avoid loading unused format handlers

            output, _mapping, binding = xlsx.confirm(
                source, decisions, labels, allow_no_matches=options["allow_no_matches"]
            )
            extension = "xlsx"
        else:
            from src.office import docx  # noqa: PLC0415 - avoid loading unused format handlers

            output, _mapping, binding = docx.confirm(
                source,
                decisions,
                labels,
                allow_no_matches=options["allow_no_matches"],
                converter=row["converter_version"],
                allow_page_fields=True,
            )
            extension = "docx"
        if binding != {
            "source_sha256": row["normalized_sha256"],
            "decisions_sha256": row["decisions_sha256"],
            "result_sha256": digest(output),
            "engine": row["engine_version"],
            "converter": row["converter_version"],
        }:
            _fail("invalid_configuration")
        original = files.read(options["document_id"], f"original.{row['kind']}", limit=_LIMIT)
        if digest(original) != row["source_sha256"]:
            _fail("invalid_configuration")
        capsule = seal_pair(original, output, row["kind"])
        checkpoint()
        progress("archive", 95)
        return {f"result.{extension}": output, "keys.yaml": capsule, "binding.json": encoded(binding)}
    except OfficeContentError as error:
        # Only known, constant parser codes leave this layer.
        allowed = {
            "invalid_document",
            "unsupported_document",
            "unsupported_workbook",
            "format_mismatch",
            "unreviewable_content",
            "pending_decisions",
            "no_matches_confirmation_required",
            "overlapping_masks",
            "formula_target",
            "accepted_value_remains",
            "native_unavailable",
            "invalid_decisions",
            "marker_collision",
            "unsupported_formula",
            "unsupported_content",
            "unsupported_word_field",
            "external_relationship",
            "docx_custom_xml",
            "unsupported_rtf",
            "conversion_failed",
            "conversion_mismatch",
            "rtf_active_content",
            "file_too_large",
        }
        code = str(error) if str(error) in allowed else "invalid_package"
        raise JobExecutionError(code, retryable=code == "native_unavailable") from None
    except JobExecutionError:
        raise
    except ValueError, KeyError, TypeError:
        _fail("invalid_configuration")
