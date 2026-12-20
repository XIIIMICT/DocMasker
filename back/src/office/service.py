"""Server-owned Office review snapshots and fenced prepared-artifact publication."""

from __future__ import annotations

import contextlib
import io
import json
import time
import zipfile
from collections.abc import Generator

from src.auth.context import owner_id
from src.config import get_settings
from src.errors import ApiError
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.repository import JobNotFoundError
from src.jobs.routing import enqueue
from src.office.dependencies import office_repository, office_store
from src.office.repository import OfficeConflictError, OfficeMissingError
from src.office.storage import OfficeStore, digest
from src.office.version import engine_version
from src.processing_profiles import Profile, bind, load


def encoded(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def actor() -> str:
    value = owner_id()
    if value is None:
        msg = "authentication_required"
        raise ApiError(msg, "Войдите в приложение.", 401)
    return value


def enabled() -> None:
    settings = get_settings()
    if not settings.office_confirmation_enabled or not settings.original_recovery_enabled:
        msg = "office_disabled"
        raise ApiError(msg, "Подтверждённая обработка Office пока отключена.", 404)


def create(
    source: bytes,
    filename: str,
    labels: list[str],
    *,
    start: bool = True,
    strict: bool = False,
    download_profile: str = "basic",
    processing_profile: Profile | None = None,
) -> dict:
    enabled()
    owner = actor()
    suffix = filename.rpartition(".")[2].lower()
    kind = "rtf" if source.startswith(b"{\\rtf") else suffix if suffix in {"xlsx", "xlsm"} else "docx"
    policy = bind(processing_profile, kind, get_settings()) if processing_profile is not None else None
    if kind == "rtf" and not get_settings().rtf_import_enabled:
        code = "rtf_disabled"
        raise ApiError(code, "Импорт RTF пока отключён.", 415)
    if kind == "xlsm" and not get_settings().xlsm_import_enabled:
        code = "xlsm_disabled"
        raise ApiError(code, "Импорт XLSM пока отключён.", 415)
    if not source or len(source) > 25 * 1024**2 or (kind != "rtf" and not source.startswith(b"PK\x03\x04")):
        msg = "invalid_document"
        raise ApiError(msg, "Ожидается поддерживаемый документ Office.", 422)
    repo, files = office_repository(), office_store()
    row = repo.create(owner, kind, digest(source))
    identifier = str(row["id"])
    try:
        files.write(identifier, "original", source)
        files.write(
            identifier,
            "metadata.json",
            encoded(
                {
                    "filename": filename[:255],
                    "bytes": len(source),
                    "selected_types": labels,
                    "strict": strict,
                    "download_profile": "strict" if strict else download_profile,
                    **({"processing_policy": policy.serialize(), "download_profile": policy.profile} if policy else {}),
                }
            ),
        )
        if start:
            launch(identifier, 1, "review", fresh_original=source)
        return state(identifier)
    except Exception:
        repo.delete(identifier, owner)
        files.delete(identifier)
        raise


def launch(
    identifier: str,
    revision: int,
    operation: str,
    *,
    allow_no_matches: bool = False,
    fresh_original: bytes | None = None,
) -> dict:
    enabled()
    owner, repo, files = actor(), office_repository(), office_store()
    repo.get(identifier, owner)
    with files.lock(identifier):
        metadata = json.loads(files.read(identifier, "metadata.json"))
        snapshot = metadata.get("processing_policy")
        policy = load(snapshot) if snapshot is not None else None
        row = repo.reserve(identifier, owner, revision, operation)
        files.path(identifier, "error.json").unlink(missing_ok=True)
        operation = row["operation"]
        token = str(row["operation_token"])
        options = {
            "document_id": identifier,
            "owner_id": owner,
            "token": token,
            "revision": revision,
            "allow_no_matches": allow_no_matches,
        }
        try:
            accepted = enqueue(
                "office_review" if operation == "review" else "office_confirm",
                input_bytes=fresh_original
                if fresh_original is not None
                else files.read(identifier, "original" if operation == "review" else "source.docx"),
                immutable_office_original=files.path(identifier, "original") if fresh_original is not None else None,
                keys_bytes=encoded(options),
                policy=policy,
            )
            if not repo.attach_job(identifier, owner, token, accepted.job_id, operation):
                job_repository().request_cancel(accepted.job_id)
                raise OfficeConflictError  # noqa: TRY301 - revoke staging on every publication conflict
        except Exception:
            repo.failed(identifier, owner, token, "queue_unavailable")
            raise
    return {"id": identifier, "job_id": accepted.job_id}


def reconcile(identifier: str, owner: str) -> dict:
    """Idempotent recovery also closes a process crash after job success."""
    repo, files, jobs = office_repository(), office_store(), job_repository()
    repo.get(identifier, owner)
    with files.lock(identifier):
        row = repo.get(identifier, owner)
        if row["state"] not in {"queued", "processing", "read"} or not row["operation_token"]:
            return row
        operation = "confirm" if row["normalized_sha256"] else "review"
        job_id = row[f"{operation}_job_id"]
        if job_id is None:
            # A crash while staging cannot leave an invisible permanent lock.
            if time.time() - row["created_at"].timestamp() > 300:
                repo.failed(identifier, owner, str(row["operation_token"]), "queue_unavailable")
            return repo.get(identifier, owner)
        try:
            job = jobs.get(str(job_id))
        except JobNotFoundError:
            repo.failed(identifier, owner, str(row["operation_token"]), "artifact_expired")
            return repo.get(identifier, owner)
        if job.owner_id != owner:
            raise OfficeMissingError
        if job.status in {"failed", "cancelled", "expired"}:
            # Never persist arbitrary parser or queue text in this ledger.
            from src.office.isolated import ERRORS  # noqa: PLC0415 - error vocabulary only

            code = job.error_code if job.error_code in ERRORS else "processing_failed"
            repo.failed(identifier, owner, str(row["operation_token"]), code)
        elif job.status == "succeeded":
            with zipfile.ZipFile(io.BytesIO(artifact_store().read(job.id, "result"))) as archive:
                token = str(row["operation_token"])
                if operation == "review":
                    source, review = archive.read("source.docx"), archive.read("review.json")
                    payload = json.loads(review)
                    initial = []
                    empty = encoded(initial)
                    files.write(identifier, "source.docx", source)
                    files.write(identifier, "review.json", review)
                    files.write(identifier, f"decisions-{digest(empty)}.json", empty)
                    repo.reviewed(
                        identifier,
                        owner,
                        token,
                        normalized=digest(source),
                        decisions=digest(empty),
                        engine=payload["engine"],
                        kind=payload.get("kind"),
                        converter=payload["converter"],
                    )
                else:
                    result, key = archive.read("masked.docx"), archive.read("keys.yaml")
                    binding = json.loads(archive.read("binding.json"))
                    if (
                        binding["result_sha256"] != digest(result)
                        or binding["source_sha256"] != row["normalized_sha256"]
                    ):
                        raise OfficeConflictError
                    files.write(identifier, f"prepared-{digest(result)}.docx", result)
                    files.write(identifier, f"prepared-{digest(result)}.yaml", key)
                    repo.confirmed(
                        identifier,
                        owner,
                        token,
                        row["revision"],
                        decisions=binding["decisions_sha256"],
                        result=digest(result),
                        engine=binding["engine"],
                        converter=binding["converter"],
                    )
        return repo.get(identifier, owner)


def state(identifier: str, *, include_review: bool = True) -> dict:
    enabled()
    owner, files = actor(), office_store()
    row = reconcile(identifier, owner)
    metadata = json.loads(files.read(identifier, "metadata.json"))
    payload = {
        "id": identifier,
        "kind": row["kind"],
        "state": row["state"],
        "revision": row["revision"],
        "expires_at": row["expires_at"].isoformat(),
        "filename": metadata["filename"],
        "bytes": metadata["bytes"],
        "download_profile": "strict" if metadata.get("strict") else metadata.get("download_profile", "basic"),
        "processing_policy": metadata.get("processing_policy"),
        "selected_types": metadata["selected_types"],
        "error_code": row["error_code"],
        "review": None,
        "decisions": [],
        "locations": [],
    }
    if include_review and row["normalized_sha256"]:
        payload["review"] = json.loads(files.read(identifier, "review.json"))
        payload["decisions"] = json.loads(files.read(identifier, f"decisions-{row['decisions_sha256']}.json"))
    if row["state"] in {"queued", "error"}:
        job_id = row["confirm_job_id"] or row["review_job_id"]
        with contextlib.suppress(JobNotFoundError):
            job = job_repository().get(str(job_id)) if job_id else None
            if job is None:
                return payload
            if job.owner_id != owner:
                raise OfficeMissingError
            if include_review and row["state"] == "error" and job.status == "failed":
                name = f"error-{job.id}-{job.attempt}.json"
                if not files.path(identifier, name).is_file():
                    name = "error.json"  # Retained diagnostics from earlier releases.
                if files.path(identifier, name).is_file():
                    payload["locations"] = json.loads(files.read(identifier, name, 4096)).get("locations", [])
            payload["processing"] = {
                "operation": "confirm" if row["confirm_job_id"] else "review",
                "phase": job.phase,
                "progress": job.progress,
            }
            if job.status in {"running", "cancelling"}:
                payload["state"] = "read" if job.phase in {"rewrite", "archive"} else "processing"
    return payload


def overview() -> dict:
    enabled()
    owner, files = actor(), office_store()
    documents = []
    for row in office_repository().recent(owner, limit=None):
        identifier = str(row["id"])
        try:
            entry = state(identifier, include_review=False)
            entry["stored_bytes"] = files.stored_bytes(identifier)
            documents.append(entry)
        except OfficeMissingError:
            # An entry can expire or be removed in another tab during listing.
            continue
    return {"documents": documents}


def edit(identifier: str, revision: int, decisions: list[dict]) -> dict:
    enabled()
    owner, files, repo = actor(), office_store(), office_repository()
    repo.get(identifier, owner)
    data = encoded(decisions)
    if len(data) > 4 * 1024**2:
        msg = "decisions_too_large"
        raise ApiError(msg, "Слишком много решений.", 413)
    with files.lock(identifier):
        row = repo.get(identifier, owner)
        old_job = row["confirm_job_id"]
        files.write(identifier, f"decisions-{digest(data)}.json", data)
        repo.edit(identifier, owner, revision, digest(data))
        if old_job is not None:
            with contextlib.suppress(JobNotFoundError):
                job_repository().request_cancel(str(old_job))
    return state(identifier)


@contextlib.contextmanager
def archive_budget() -> Generator[None]:
    from src.jobs.capacity import native_operation  # noqa: PLC0415

    with native_operation(get_settings(), "generic", "basic", format_group="zip"):
        yield


def artifact(identifier: str, kind: str) -> tuple[bytes, str, str]:
    enabled()
    owner, files, repo = actor(), office_store(), office_repository()
    reconcile(identifier, owner)
    with files.lock(identifier):
        row = repo.get(identifier, owner)
        if kind == "source" and row["normalized_sha256"]:
            extension = "xlsx" if row["kind"] in {"xlsx", "xlsm"} else "docx"
            return files.read(identifier, "source.docx"), "application/octet-stream", f"source.{extension}"
        row = repo.download(identifier, owner, engine=engine_version())
        if kind == "archive":
            with archive_budget():
                # The retention deadline can pass while obtaining admission.
                row = repo.download(identifier, owner, engine=engine_version())
                return _archive(identifier, files, row)
        if kind not in {"result", "keys"}:
            raise OfficeMissingError
        suffix = "docx" if kind == "result" else "yaml"
        value = files.read(identifier, f"prepared-{row['result_sha256']}.{suffix}")
        if kind == "result" and digest(value) != row["result_sha256"]:
            raise OfficeConflictError
        extension = "xlsx" if kind == "result" and row["kind"] in {"xlsx", "xlsm"} else suffix
        return value, "application/octet-stream", f"{'document' if kind == 'result' else 'keys'}.{extension}"


def _archive(identifier: str, files: OfficeStore, row: dict) -> tuple[bytes, str, str]:
    result = files.read(identifier, f"prepared-{row['result_sha256']}.docx")
    if digest(result) != row["result_sha256"]:
        raise OfficeConflictError
    extension = "xlsx" if row["kind"] in {"xlsx", "xlsm"} else "docx"
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(f"document.{extension}", result)
        archive.writestr("keys.yaml", files.read(identifier, f"prepared-{row['result_sha256']}.yaml"))
    return output.getvalue(), "application/zip", "document-and-keys.zip"


def delete(identifier: str) -> dict:
    enabled()
    owner, files, repo = actor(), office_store(), office_repository()
    repo.get(identifier, owner)
    with files.lock(identifier):
        row = repo.delete(identifier, owner)
        pending = False
        for key in ("review_job_id", "confirm_job_id"):
            if row[key] is not None:
                with contextlib.suppress(JobNotFoundError):
                    status = job_repository().request_cancel(str(row[key]))
                    if status in {"running", "cancelling"}:
                        pending = True
                    else:
                        artifact_store().delete(str(row[key]))
        if not pending:
            files.delete(identifier)
        return {"deleted": not pending, "deletion_pending": pending}


def completed(job_id: str) -> None:
    """Publish only after durable fenced job success; do not require browser polling."""
    job = job_repository().get(job_id)
    if job.kind == "office_batch" and job.owner_id is not None:
        from src.office.batches import reconcile as reconcile_batch  # noqa: PLC0415 - service dependency cycle

        options = json.loads(artifact_store().read(job_id, "keys"))
        with contextlib.suppress(OfficeMissingError):
            reconcile_batch(options["batch_id"], job.owner_id)
        return
    if job.kind not in {"office_review", "office_confirm"} or job.owner_id is None:
        return
    options = json.loads(artifact_store().read(job_id, "keys"))
    with contextlib.suppress(OfficeMissingError):
        reconcile(options["document_id"], job.owner_id)


def sweep() -> None:
    repo, files, jobs = office_repository(), office_store(), job_repository()
    from src.office.batches import sweep as sweep_batches  # noqa: PLC0415 - service dependency cycle

    sweep_batches()
    for row in repo.sweep_rows():
        identifier, owner = str(row["id"]), row["owner_id"]
        if row["deleted_at"] is None and not row["expired"]:
            with contextlib.suppress(OfficeMissingError):
                reconcile(identifier, owner)
            continue
        active = False
        for key in ("review_job_id", "confirm_job_id"):
            if row[key] is not None:
                with contextlib.suppress(JobNotFoundError):
                    status = jobs.request_cancel(str(row[key]))
                    active |= status in {"running", "cancelling"}
                    if status not in {"running", "cancelling"}:
                        artifact_store().delete(str(row[key]))
        if not active:
            with files.lock(identifier):
                files.delete(identifier)
