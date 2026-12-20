"""
Bridge between synchronous endpoints and the job queue (ADR-0002).

Kept import-light: `masking.router` imports this module, while `jobs.api`
imports `masking.router.upload_limits` — a direct router→api import would
create a cycle.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import TYPE_CHECKING

from src.config import Settings, get_settings

from .admission import pdf_admission
from .dependencies import artifact_store, job_repository, should_use_job
from .models import JobKind
from .repository import JobNotFoundError
from .schemas import JobAccepted

if TYPE_CHECKING:
    from src.processing_profiles import ProcessingPolicy

    from .cache import CacheFingerprint
    from .storage import ArtifactStore


def job_urls(job_id: str) -> tuple[str, str]:
    """(status_url, result_url) for an accepted job."""
    return f"/api/jobs/{job_id}", f"/api/jobs/{job_id}/result"


def accepted(job_id: str) -> JobAccepted:
    """Build the 202 response payload."""
    status_url, result_url = job_urls(job_id)
    return JobAccepted(job_id=job_id, status="queued", status_url=status_url, result_url=result_url)


def _digest_of(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _digest_of_path(path: Path) -> str:
    """Hash a staged file in bounded chunks (§8.5: no full read into RAM)."""
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while True:
            chunk = stream.read(64 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


@pdf_admission
def _enqueue(
    kind: JobKind,
    *,
    fingerprint: CacheFingerprint,
    keys_bytes: bytes | None,
    filename: str,
    write_input: Callable[[ArtifactStore, str], None],
    policy: ProcessingPolicy | None = None,
    expires_by: float | None = None,
) -> JobAccepted:
    """
    Staged, atomic enqueue (brief §3.3), shared by the bytes and path paths.

    1. insert a `staging` row (reserves a queue slot; worker cannot claim it);
    2. stream inputs/keys/metadata to unique private files (atomic writes);
    3. publish `staging -> queued` with all artifact references in one short DB
       transaction. On any failure the staging row is aborted and the artifacts
       cleaned up idempotently, so no partially staged job is ever exposed.
    """
    from .cache import build_cache_key

    settings: Settings = get_settings()
    store = artifact_store()
    repo = job_repository()
    if keys_bytes is not None and kind in ("review_pdf", "apply_pdf"):
        options = json.loads(keys_bytes)
        parent_id = options.get("rotation_root") if kind == "review_pdf" else options.get("job_id")
        if parent_id is not None:
            parent = repo.get(parent_id)
            if parent.kind != "review_pdf" or not parent.has_result:
                raise JobNotFoundError(parent_id)
    if policy:
        policy_key = json.dumps(policy.serialize(), sort_keys=True)
        fingerprint = replace(fingerprint, keys_hash=_digest_of(f"{fingerprint.keys_hash}:{policy_key}".encode()))
    cache_key = build_cache_key(settings, fingerprint)
    staged, created = repo.create_staging(
        kind,
        max_active=settings.jobs_max_active,
        max_attempts=settings.jobs_max_attempts,
        cache_key=cache_key,
        lane=policy.lane if policy else "shared",
        processing_policy=policy.serialize() if policy else None,
    )
    if not created:
        # An identical job is already staging/queued/running: attach to it
        # instead of duplicating expensive work (§4.5).
        return accepted(staged.id)
    try:
        write_input(store, staged.id)
        store.write(staged.id, "name", filename.encode("utf-8"))
        store.write(staged.id, "kind", kind.encode("ascii"))
        if keys_bytes is not None:
            store.write(staged.id, "keys", keys_bytes)
    except Exception:
        if repo.abort_staging(staged.id, "staging_failed"):
            store.delete(staged.id)
        raise
    try:
        repo.publish_staging(
            staged.id,
            input_artifact="input",
            keys_artifact="keys" if keys_bytes is not None else None,
            ttl_seconds=settings.jobs_ttl_seconds,
            **({"expires_by": expires_by} if expires_by is not None else {}),
        )
    except Exception:
        if repo.abort_staging(staged.id, "staging_failed"):
            store.delete(staged.id)
        raise
    return accepted(staged.id)


def enqueue(
    kind: JobKind,
    *,
    input_bytes: bytes,
    keys_bytes: bytes | None = None,
    filename: str = "",
    policy: ProcessingPolicy | None = None,
    immutable_office_original: Path | None = None,
) -> JobAccepted:
    """Enqueue an in-memory (small text / sync-overflow) operation."""
    from .cache import fingerprint_for

    key_material = fingerprint_for(
        kind,
        input_bytes=input_bytes,
        keys_bytes=keys_bytes,
        filename=filename,
    )
    if immutable_office_original is not None and kind != "office_review":
        msg = "Only an initial Office review may reference an immutable original."
        raise ValueError(msg)

    def write_input(store: ArtifactStore, job_id: str) -> None:
        if immutable_office_original is None:
            store.write(job_id, "input", input_bytes)
        else:
            store.write_office_input(job_id, immutable_office_original, input_bytes, key_material.input_hash)

    return _enqueue(
        kind,
        fingerprint=key_material,
        keys_bytes=keys_bytes,
        filename=filename,
        write_input=write_input,
        policy=policy,
    )


def enqueue_from_path(
    kind: JobKind,
    *,
    input_path: Path,
    input_digest: str,
    keys_bytes: bytes | None = None,
    filename: str = "",
    policy: ProcessingPolicy | None = None,
    expires_by: float | None = None,
) -> JobAccepted:
    """
    Enqueue a large staged upload without ever loading it into one `bytes`.

    The versioned cache key uses the streamed SHA-256 digest of the exact file
    (§4.2); `ArtifactStore.copy_from` streams the file into the spool.
    """
    from .cache import fingerprint_for

    key_material = fingerprint_for(
        kind,
        input_bytes=None,
        input_digest=input_digest,
        keys_bytes=keys_bytes,
        filename=filename,
    )
    return _enqueue(
        kind,
        fingerprint=key_material,
        keys_bytes=keys_bytes,
        filename=filename,
        write_input=lambda store, job_id: store.copy_from(job_id, "input", input_path),
        policy=policy,
        expires_by=expires_by,
    )


def enqueue_docx_review(
    *,
    input_bytes: bytes,
    filename: str,
    include_amounts: bool,
    paragraph_count: int = 0,
    selected_types: tuple[str, ...] | None = None,
    profile_snapshot: dict | None = None,
) -> JobAccepted:
    """Queue candidate detection without applying any document changes."""
    from .cache import fingerprint_for

    extra = {"profile_snapshot": profile_snapshot} if profile_snapshot is not None else {}
    fingerprint = fingerprint_for(
        "review_docx",
        input_bytes=input_bytes,
        keys_bytes=json.dumps({"include_amounts": include_amounts, "selected_types": selected_types, **extra}).encode(
            "ascii"
        ),
        filename=filename,
    )
    return _enqueue(
        "review_docx",
        fingerprint=fingerprint,
        keys_bytes=json.dumps(
            {
                "include_amounts": include_amounts,
                "paragraph_count": paragraph_count,
                "selected_types": selected_types,
                **extra,
            },
            separators=(",", ":"),
        ).encode("ascii"),
        filename=filename,
        write_input=lambda store, job_id: store.write(job_id, "input", input_bytes),
    )


def enqueue_docx_review_apply(*, input_bytes: bytes, filename: str, decisions: bytes) -> JobAccepted:
    """Queue rewrite of the accepted review decisions for a large DOCX."""
    from .cache import fingerprint_for

    return _enqueue(
        "apply_review",
        fingerprint=fingerprint_for("apply_review", input_bytes=input_bytes, keys_bytes=decisions, filename=filename),
        keys_bytes=decisions,
        filename=filename,
        write_input=lambda store, job_id: store.write(job_id, "input", input_bytes),
    )


def enqueue_xlsx_review(*, input_bytes: bytes, filename: str, assignments: bytes) -> JobAccepted:
    """Queue Excel proposal detection and retain only the private source artifact."""
    from .cache import fingerprint_for

    return _enqueue(
        "review_xlsx",
        fingerprint=fingerprint_for("review_xlsx", input_bytes=input_bytes, keys_bytes=assignments, filename=filename),
        keys_bytes=assignments,
        filename=filename,
        write_input=lambda store, job_id: store.write(job_id, "input", input_bytes),
    )


def needs_job(*, text: str | None = None, data: bytes | None = None, paragraph_count: int = 0) -> bool:
    """Public wrapper over the configurable threshold."""
    return should_use_job(text=text, data=data, paragraph_count=paragraph_count)


def count_docx_paragraphs(data: bytes) -> int:
    """
    Streaming paragraph estimate (Phase 6 §10).

    Opens `word/document.xml` as a `ZipExtFile` and counts `w:p` end events
    with an incremental pull parser instead of `archive.read()` + a byte
    `count()` over the whole (possibly huge) XML part. Parsing is hardened
    (`resolve_entities=False`, `no_network=True`, `huge_tree=False`) since this
    is untrusted input. This is a cheap threshold heuristic only: a malformed
    package returns 0 and real validation still runs on the sync path / at job
    submission. Namespace prefixes are irrelevant — the local name `p` is what
    matters, so a custom prefix still counts correctly.
    """
    import io
    import zipfile

    from lxml import etree  # ty: ignore[missing-module-member]

    try:
        with (
            zipfile.ZipFile(io.BytesIO(data)) as archive,
            archive.open("word/document.xml") as xml,
        ):
            count = 0
            context = etree.iterparse(
                xml,
                events=("end",),
                recover=True,
                resolve_entities=False,
                no_network=True,
                huge_tree=False,
            )
            for _event, element in context:
                if etree.QName(element).localname == "p":
                    count += 1
                # Bounded memory: release parsed nodes as we go.
                element.clear()
                while element.getprevious() is not None:
                    del element.getparent()[0]
            return count
    except KeyError, zipfile.BadZipFile, etree.XMLSyntaxError, ValueError:
        return 0
