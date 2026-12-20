"""Private worker operations for owner-scoped Office reviews."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, NoReturn

from src.jobs.dependencies import job_repository
from src.jobs.operations import JobExecutionError
from src.masking.profiles import checked_snapshot
from src.office.dependencies import office_repository, office_store
from src.office.errors import OfficeContentError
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


def restore(
    store: ArtifactStore, job_id: str, *, progress: Callable[[JobPhase, int], None], checkpoint: Callable[[], None]
) -> dict[str, bytes]:
    from src.office.engine_client import execute as run_engine  # noqa: PLC0415
    from src.processing_profiles import load  # noqa: PLC0415

    job = job_repository().get(job_id)
    if job.kind != "restore_original" or not job.owner_sub:
        _fail("invalid_configuration")
    security = load((job.processing_policy or {}).get("processing_profile", "basic"))
    if job.processing_policy != {"processing_profile": security.profile}:
        _fail("invalid_configuration")
    source, capsule = store.read(job_id, "input"), store.read(job_id, "keys")
    checkpoint()
    progress("rewrite", 60)
    result = run_engine(
        store.root,
        source,
        {"action": "restore", "kind": "portable"},
        {"capsule": capsule},
        checkpoint=checkpoint,
        path=security.socket("office"),
    )
    checkpoint()
    progress("archive", 95)
    return result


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
        from src.processing_profiles import load  # noqa: PLC0415

        security = load(row["processing_profile"])
        if job.processing_policy != {"processing_profile": security.profile} and not (
            job.processing_policy is None and security.profile == "basic"
        ):
            _fail("invalid_configuration")
        doc_format = "xlsx" if row["kind"] in {"xlsx", "xlsm"} else "docx"
        selected = checked_snapshot(row["profile"], doc_format)
        source = store.read(job_id, "input")
        if digest(source) != (row["source_sha256"] if job.kind == "office_review" else row["normalized_sha256"]):
            _fail("invalid_configuration")
        checkpoint()
        progress("validation", 10)

        from src.office.engine_client import execute as run_engine  # noqa: PLC0415

        inputs: dict[str, bytes] = {}
        if files.path(options["document_id"], "handoff.json").is_file():
            inputs["handoff.json"] = files.read(options["document_id"], "handoff.json", limit=2 * 1024**2)
        request = {
            "action": "review" if job.kind == "office_review" else "confirm",
            "kind": row["kind"],
            "profile": selected.model_dump(),
            "source_digest": digest(source),
            "engine": engine_version(),
            "allow_no_matches": options["allow_no_matches"],
            "converter": row["converter_version"],
            "decisions_digest": row["decisions_sha256"],
            "original_digest": row["source_sha256"],
        }
        if job.kind == "office_confirm":
            analysis_data = files.read(options["document_id"], row["analysis_artifact"], limit=_LIMIT)
            decision_data = files.read(
                options["document_id"], f"decisions-{row['decisions_sha256']}.json", limit=_LIMIT
            )
            original = files.read(options["document_id"], f"original.{row['kind']}", limit=_LIMIT)
            if (
                digest(analysis_data) != row["analysis_sha256"]
                or digest(decision_data) != row["decisions_sha256"]
                or digest(original) != row["source_sha256"]
                or row["engine_version"] != engine_version()
            ):
                _fail("invalid_configuration")
            inputs.update({"analysis.json": analysis_data, "decisions.json": decision_data, "original": original})
        checkpoint()
        progress("detection" if job.kind == "office_review" else "rewrite", 60)
        outputs = run_engine(store.root, source, request, inputs, checkpoint=checkpoint, path=security.socket("office"))
        checkpoint()
        progress("archive", 95)
        return outputs  # noqa: TRY300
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
