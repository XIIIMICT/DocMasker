"""Durable Office operations; native parsing is delegated without credentials."""

from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING

from src.config import get_settings
from src.jobs.dependencies import job_repository
from src.jobs.operations import JobExecutionError
from src.office.dependencies import office_repository, office_store
from src.office.isolated import OfficeNativeError, run
from src.office.recovery import ServerKeys, restore_original, seal_original, seal_pair
from src.office.storage import digest
from src.processing_profiles import load

if TYPE_CHECKING:
    from collections.abc import Callable

    from src.jobs.models import JobPhase
    from src.jobs.storage import ArtifactStore
    from src.processing_profiles import ProcessingPolicy


def keyring() -> ServerKeys | None:
    settings = get_settings()
    if not settings.original_recovery_key_file and not settings.original_recovery_backup_file:
        return None
    return ServerKeys.load(
        Path(settings.original_recovery_key_file or ""), Path(settings.original_recovery_backup_file or "")
    )


def execute(
    store: ArtifactStore,
    identifier: str,
    *,
    progress: Callable[[JobPhase, int], None],
    checkpoint: Callable[[], None],
    policy: ProcessingPolicy | None = None,
) -> dict[str, bytes]:
    settings = get_settings()
    kind = store.read(identifier, "kind").decode("ascii")
    if not settings.office_confirmation_enabled or not settings.original_recovery_enabled:
        msg = "office_disabled"
        raise JobExecutionError(msg)
    source = store.read(identifier, "input")
    raw_options = store.read(identifier, "keys")
    checkpoint()
    progress("validation", 10)
    if kind == "office_batch":
        if not settings.office_batch_enabled:
            code = "office_disabled"
            raise JobExecutionError(code)
        options = json.loads(raw_options)
        snapshot = options.get("processing_policy")
        from src.office.batches import get as get_batch  # noqa: PLC0415 - avoid service dependency cycle

        batch = get_batch(options["batch_id"], job_repository().get(identifier).owner_id or "")
        if batch["job_id"] is not None and str(batch["job_id"]) != identifier:
            code = "office_stale"
            raise JobExecutionError(code)
        try:
            return run(
                source,
                {
                    "kind": "zip",
                    "action": "batch",
                    "rtf_enabled": options["rtf_enabled"] and settings.rtf_import_enabled,
                    "xlsm_enabled": settings.xlsm_import_enabled,
                },
                checkpoint=checkpoint,
                policy=load(snapshot) if snapshot is not None else None,
            )
        except OfficeNativeError as error:
            raise JobExecutionError(str(error), retryable=str(error) == "native_unavailable") from None
    if kind == "restore_original":
        if policy is not None and policy.profile != "basic":
            try:
                return run(
                    source,
                    {"kind": "portable", "action": "restore_original"},
                    keys=raw_options,
                    policy=policy,
                    checkpoint=checkpoint,
                )
            except OfficeNativeError as error:
                raise JobExecutionError(str(error), retryable=str(error) == "native_unavailable") from None
        try:
            restored, extension = restore_original(source, raw_options, keyring())
        except ValueError:
            msg = "invalid_keys"
            raise JobExecutionError(msg) from None
        checkpoint()
        progress("archive", 95)
        return {f"original.{extension}": restored}
    options = json.loads(raw_options)
    repository, files = office_repository(), office_store()
    row = repository.get(options["document_id"], options["owner_id"])
    if row["kind"] == "rtf" and not settings.rtf_import_enabled:
        code = "office_disabled"
        raise JobExecutionError(code)
    if str(row["operation_token"]) != options["token"] or row["revision"] != options["revision"]:
        msg = "office_stale"
        raise JobExecutionError(msg)
    metadata = json.loads(files.read(str(row["id"]), "metadata.json"))
    snapshot = metadata.get("processing_policy")
    request = {
        "kind": row["kind"],
        "action": "review" if kind == "office_review" else "confirm",
        "selected_types": metadata["selected_types"],
        "strict": metadata.get("strict") is True,
        "xlsm_enabled": settings.xlsm_import_enabled,
    }
    if kind == "office_confirm":
        request |= {
            "decisions": json.loads(files.read(str(row["id"]), f"decisions-{row['decisions_sha256']}.json")),
            "allow_no_matches": options.get("allow_no_matches") is True,
        }
        if digest(source) != row["normalized_sha256"]:
            msg = "office_stale"
            raise JobExecutionError(msg)
    elif digest(source) != row["source_sha256"]:
        msg = "office_stale"
        raise JobExecutionError(msg)
    attempt = job_repository().get(identifier).attempt
    progress("detection" if kind == "office_review" else "rewrite", 25)
    try:
        outputs = run(source, request, checkpoint=checkpoint, policy=load(snapshot) if snapshot is not None else None)
    except OfficeNativeError as error:
        if error.locations:
            document_id = str(row["id"])
            with files.lock(document_id):
                current = repository.get(document_id, options["owner_id"])
                checkpoint()
                if str(current["operation_token"]) == options["token"]:
                    files.write(
                        document_id,
                        f"error-{identifier}-{attempt}.json",
                        json.dumps({"locations": error.locations}).encode(),
                    )
        raise JobExecutionError(str(error), retryable=str(error) == "native_unavailable") from None
    checkpoint()
    if kind == "office_confirm":
        binding = json.loads(outputs["binding.json"])
        if any(
            binding[key] != value
            for key, value in {
                "source_sha256": row["normalized_sha256"],
                "decisions_sha256": row["decisions_sha256"],
                "engine": row["engine_version"],
                "converter": row["converter_version"],
                "result_sha256": digest(outputs["masked.docx"]),
            }.items()
        ):
            msg = "office_stale"
            raise JobExecutionError(msg)
        original = files.read(str(row["id"]), "original")
        if digest(original) != row["source_sha256"]:
            msg = "office_stale"
            raise JobExecutionError(msg)
        mapping = outputs.pop("mapping.yaml")
        legacy = None if row["kind"] == "rtf" else keyring()
        if legacy is None:
            outputs["keys.yaml"] = seal_pair(original, outputs["masked.docx"], row["kind"])
        else:
            outputs["keys.yaml"] = seal_original(
                original,
                outputs["masked.docx"],
                mapping.decode(),
                kind=row["kind"],
                keyring=legacy,
                engine=binding["engine"],
                converter=binding["converter"],
            )
    progress("archive", 95)
    return outputs
