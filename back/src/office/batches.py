"""Owner-scoped batch manifests on the existing durable PostgreSQL queue."""

from __future__ import annotations

import contextlib
import io
import json
import time
import uuid
import zipfile
from collections.abc import Generator
from datetime import timedelta
from typing import TYPE_CHECKING

from sqlalchemy import func, insert, select, update

from src.config import get_settings
from src.errors import ApiError
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.repository import JobNotFoundError
from src.jobs.routing import enqueue
from src.jobs.schema import office_batches as batches
from src.office import service
from src.office.dependencies import office_repository, office_store
from src.office.recovery_batch import MAX_PACKAGE_BYTES, MAX_PAIRS
from src.office.repository import TTL_SECONDS, OfficeConflictError, OfficeMissingError
from src.office.storage import digest
from src.processing_profiles import bind, load

if TYPE_CHECKING:
    from src.processing_profiles import Profile


def enabled() -> None:
    service.enabled()
    if not get_settings().office_batch_enabled:
        code = "office_batch_disabled"
        raise ApiError(code, "Пакетная обработка отключена.", 404)


def get(identifier: str, owner: str) -> dict:
    with office_repository().engine.connect() as conn:
        row = (
            conn.execute(
                select(batches).where(
                    batches.c.id == office_repository().identity(identifier),
                    batches.c.owner_id == owner,
                    batches.c.deleted_at.is_(None),
                    batches.c.expires_at > func.clock_timestamp(),
                )
            )
            .mappings()
            .one_or_none()
        )
    if row is None:
        raise OfficeMissingError
    return dict(row)


def create(source: bytes, filename: str, labels: list[str], processing_profile: Profile | None = None) -> dict:
    enabled()
    policy = bind(processing_profile, "zip", get_settings()) if processing_profile is not None else None
    snapshot = {"processing_policy": policy.serialize()} if policy else {}
    owner, identifier, files = service.actor(), str(uuid.uuid4()), office_store()
    with office_repository().engine.begin() as conn:
        now = conn.execute(select(func.clock_timestamp())).scalar_one()
        conn.execute(
            insert(batches).values(
                id=uuid.UUID(identifier),
                owner_id=owner,
                created_at=now,
                expires_at=now + timedelta(seconds=TTL_SECONDS),
            )
        )
    try:
        files.write(
            identifier,
            "metadata.json",
            service.encoded({"filename": filename[:255], "bytes": len(source), "selected_types": labels, **snapshot}),
        )
        accepted = enqueue(
            "office_batch",
            input_bytes=source,
            keys_bytes=service.encoded(
                {"batch_id": identifier, "rtf_enabled": get_settings().rtf_import_enabled, **snapshot}
            ),
            policy=policy,
        )
        with office_repository().engine.begin() as conn:
            conn.execute(
                update(batches).where(batches.c.id == uuid.UUID(identifier)).values(job_id=uuid.UUID(accepted.job_id))
            )
    except Exception:
        delete(identifier)
        raise
    return state(identifier)


def reconcile(identifier: str, owner: str) -> dict:
    row, files, repository = get(identifier, owner), office_store(), office_repository()
    with files.lock(identifier):
        row = get(identifier, owner)
        if files.path(identifier, "manifest.json").is_file():
            return json.loads(files.read(identifier, "manifest.json"))
        if row["job_id"] is None:
            return {"state": "error" if time.time() - row["created_at"].timestamp() > 300 else "queued", "entries": []}
        try:
            job = job_repository().get(str(row["job_id"]))
        except JobNotFoundError:
            return {"state": "error", "entries": []}
        if job.owner_id != owner:
            raise OfficeMissingError
        if job.status != "succeeded":
            return {
                "state": "error" if job.status in {"failed", "cancelled", "expired"} else "processing",
                "entries": [],
                "processing": {"phase": job.phase, "progress": job.progress},
            }
        with zipfile.ZipFile(io.BytesIO(artifact_store().read(job.id, "result"))) as archive:
            if files.path(identifier, "plan.json").is_file():
                plan = json.loads(files.read(identifier, "plan.json"))
            else:
                plan = json.loads(archive.read("batch.json"))
                for entry in plan["entries"]:
                    entry["document_id"] = str(uuid.uuid4()) if entry["artifact"] else None
                files.write(identifier, "plan.json", service.encoded(plan))
            metadata = json.loads(files.read(identifier, "metadata.json"))
            snapshot = metadata.get("processing_policy")
            child_policy = (
                {"processing_policy": snapshot, "download_profile": load(snapshot).profile}
                if snapshot is not None
                else {}
            )
            for entry in plan["entries"]:
                child = entry["document_id"]
                if child is None:
                    continue
                original = archive.read(entry["artifact"])
                try:
                    repository.get(child, owner)
                except OfficeMissingError:
                    repository.create(
                        owner, entry["kind"], digest(original), identifier=child, deadline=row["expires_at"]
                    )
                files.write(child, "original", original)
                files.write(
                    child,
                    "metadata.json",
                    service.encoded(
                        {
                            "filename": entry["filename"],
                            "bytes": entry["bytes"],
                            "selected_types": metadata["selected_types"],
                            **child_policy,
                        }
                    ),
                )
            result = {"state": "ready", "entries": plan["entries"]}
            files.write(identifier, "manifest.json", service.encoded(result))
            return result


def state(identifier: str) -> dict:
    enabled()
    owner = service.actor()
    row = get(identifier, owner)
    payload = reconcile(identifier, owner)
    metadata = json.loads(office_store().read(identifier, "metadata.json"))
    entries = []
    for entry in payload["entries"]:
        value = {key: entry[key] for key in ("index", "filename", "bytes", "kind", "state", "reason", "document_id")}
        if entry["document_id"]:
            try:
                document = service.state(entry["document_id"], include_review=False)
                value |= {"state": document["state"], "revision": document["revision"]}
                if "processing" in document:
                    value["processing"] = document["processing"]
                if document["error_code"]:
                    value["reason"] = document["error_code"]
            except OfficeMissingError:
                value["state"] = "cancelled"
        entries.append(value)
    return {
        "id": identifier,
        "state": payload["state"],
        "filename": metadata["filename"],
        "bytes": metadata.get("bytes"),
        "processing_policy": metadata.get("processing_policy"),
        "entries": entries,
        "expires_at": row["expires_at"].isoformat(),
        "processing": payload.get("processing"),
    }


def recent(*, limit: int | None = 30) -> dict:
    enabled()
    owner = service.actor()
    with office_repository().engine.connect() as conn:
        identifiers = (
            conn.execute(
                select(batches.c.id)
                .where(
                    batches.c.owner_id == owner,
                    batches.c.deleted_at.is_(None),
                    batches.c.expires_at > func.clock_timestamp(),
                )
                .order_by(batches.c.created_at.desc())
                .limit(limit)
            )
            .scalars()
            .all()
        )
    return {"batches": [state(str(identifier)) for identifier in identifiers]}


def start(identifier: str, selected: list[str]) -> dict:
    enabled()
    batch = state(identifier)
    allowed = {entry["document_id"] for entry in batch["entries"] if entry["document_id"]}
    if not selected or len(set(selected)) != len(selected) or not set(selected) <= allowed:
        raise OfficeConflictError
    for child in selected:
        row = service.state(child)
        if row["state"] in {"found", "error", "cancelled"}:
            service.launch(child, row["revision"], "review")
    return state(identifier)


@contextlib.contextmanager
def _export_budget(identifier: str) -> Generator[None]:
    # Serialize parent revocation against assembly. Each child download also
    # verifies its current revision, ownership and expiry under its own lock.
    with service.archive_budget(), office_store().lock(identifier):
        get(identifier, service.actor())
        yield


def export(identifier: str) -> bytes:
    enabled()
    batch = state(identifier)
    buffer = io.BytesIO()
    confirmed = [entry for entry in batch["entries"] if entry["document_id"] and entry["state"] == "confirmed"]
    if not confirmed:
        raise OfficeConflictError
    with _export_budget(identifier), zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for count, entry in enumerate(confirmed, 1):
            child = entry["document_id"]
            value, _mime, _name = service.artifact(child, "result")
            extension = "xlsx" if entry["kind"] in {"xlsx", "xlsm"} else "docx"
            info = zipfile.ZipInfo(f"document-{count:03d}.{extension}", (1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, value)
    return buffer.getvalue()


def export_package(identifier: str, selected: list[str]) -> bytes:
    batch = state(identifier)
    entries = {entry["document_id"]: entry for entry in batch["entries"] if entry["document_id"]}
    if (
        not 1 <= len(selected) <= MAX_PAIRS
        or len(set(selected)) != len(selected)
        or any(child not in entries or entries[child]["state"] != "confirmed" for child in selected)
    ):
        raise OfficeConflictError
    total = 0
    buffer = io.BytesIO()
    with _export_budget(identifier), zipfile.ZipFile(buffer, "w", zipfile.ZIP_STORED) as output:
        for child in selected:
            entry = entries[child]
            value, _, _ = service.artifact(child, "archive")
            extension = "xlsx" if entry["kind"] in {"xlsx", "xlsm"} else "docx"
            with zipfile.ZipFile(io.BytesIO(value)) as pair:
                document = pair.read(f"document.{extension}")
                keys = pair.read("keys.yaml")
            total += len(document) + len(keys)
            if total > MAX_PACKAGE_BYTES:
                code = "batch_archive_too_large"
                raise ApiError(code, "Готовый комплект превышает 100 МиБ.", 413)
            stem = f"document-{entry['index'] + 1:03d}"
            output.writestr(f"{stem}.{extension}", document)
            output.writestr(f"{stem}.yaml", keys)
    if buffer.tell() > MAX_PACKAGE_BYTES:
        code = "batch_archive_too_large"
        raise ApiError(code, "Готовый комплект превышает 100 МиБ.", 413)
    return buffer.getvalue()


def delete(identifier: str) -> dict:
    enabled()
    owner, files = service.actor(), office_store()
    row = get(identifier, owner)
    with files.lock(identifier):
        pending = False
        with office_repository().engine.begin() as conn:
            conn.execute(update(batches).where(batches.c.id == row["id"]).values(deleted_at=func.clock_timestamp()))
        if files.path(identifier, "plan.json").is_file():
            plan = json.loads(files.read(identifier, "plan.json"))
            for entry in plan["entries"]:
                if entry["document_id"]:
                    with contextlib.suppress(OfficeMissingError):
                        pending |= service.delete(entry["document_id"])["deletion_pending"]
        if row["job_id"]:
            with contextlib.suppress(JobNotFoundError):
                status = job_repository().request_cancel(str(row["job_id"]))
                job_pending = status in {"running", "cancelling"}
                pending |= job_pending
                if not job_pending:
                    artifact_store().delete(str(row["job_id"]))
        if not pending:
            files.delete(identifier)
    return {"deleted": not pending, "deletion_pending": pending}


def sweep() -> None:
    files = office_store()
    with office_repository().engine.connect() as conn:
        rows = [
            dict(row)
            for row in conn.execute(
                select(batches, (batches.c.expires_at <= func.clock_timestamp()).label("expired"))
            ).mappings()
        ]
    for row in rows:
        identifier = str(row["id"])
        if row["deleted_at"] is None and not row["expired"]:
            with contextlib.suppress(OfficeMissingError):
                reconcile(identifier, row["owner_id"])
            continue
        active = False
        if row["job_id"]:
            with contextlib.suppress(JobNotFoundError):
                status = job_repository().request_cancel(str(row["job_id"]))
                active = status in {"running", "cancelling"}
                if not active:
                    artifact_store().delete(str(row["job_id"]))
        if not active:
            with files.lock(identifier):
                files.delete(identifier)
