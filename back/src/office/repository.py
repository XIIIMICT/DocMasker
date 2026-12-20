"""PostgreSQL authority for owner-scoped confirmed document workflows."""

from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, exists, func, insert, or_, select, update
from sqlalchemy.engine import Engine
from sqlalchemy.sql.elements import ColumnElement

from src.config import get_settings
from src.jobs.schema import jobs
from src.office.schema import office_reviews

_SHA256 = re.compile(r"^[a-f0-9]{64}$")
_ERROR_CODES = frozenset(
    {
        "artifact_expired",
        "confirm_failed",
        "invalid_document",
        "processing_failed",
        "queue_unavailable",
        "review_failed",
        "unsupported_document",
        "unsupported_workbook",
        "format_mismatch",
        "unreviewable_content",
        "pending_decisions",
        "invalid_decisions",
        "no_matches_confirmation_required",
        "overlapping_masks",
        "marker_collision",
        "formula_target",
        "unsupported_formula",
        "accepted_value_remains",
        "native_unavailable",
        "unsupported_content",
        "unsupported_word_field",
        "external_relationship",
        "docx_custom_xml",
        "invalid_package",
        "invalid_configuration",
        "dependency_unavailable",
        "artifact_io",
        "unsupported_rtf",
        "conversion_failed",
        "conversion_mismatch",
        "rtf_active_content",
        "file_too_large",
    }
)


class OfficeNotFoundError(LookupError):
    """The document is missing, expired, deleted or belongs to another user."""


class OfficeConflictError(RuntimeError):
    """The document revision or fenced operation changed concurrently."""


class OfficeRepository:
    """Store safe workflow metadata; document bytes remain in private artifacts."""

    def __init__(self, engine: Engine) -> None:
        self._engine = engine
        self._ttl_seconds = get_settings().jobs_ttl_seconds
        self._reservation_timeout = max(get_settings().staging_lease_seconds * 2, 120.0)

    @staticmethod
    def identity(identifier: str) -> uuid.UUID:
        """Accept only canonical UUIDv4 identifiers issued by this service."""
        try:
            value = uuid.UUID(identifier)
            if str(value) != identifier or value.version != 4:
                raise OfficeNotFoundError
        except (ValueError, TypeError, AttributeError) as error:
            raise OfficeNotFoundError from error
        return value

    @classmethod
    def _where(cls, identifier: str, owner_sub: str) -> tuple[ColumnElement[bool], ...]:
        return (
            office_reviews.c.id == cls.identity(identifier),
            office_reviews.c.owner_sub == owner_sub,
            office_reviews.c.deleted_at.is_(None),
            office_reviews.c.expires_at > func.clock_timestamp(),
        )

    def create(
        self,
        owner_sub: str,
        kind: str,
        source_sha256: str,
        *,
        profile: dict[str, Any] | None = None,
        processing_profile: str = "basic",
        catalog_version: str | None = None,
        expires_at: datetime | None = None,
    ) -> dict[str, Any]:
        """Create a review ledger row without storing user content or filenames."""
        if not owner_sub or kind not in {"docx", "xlsx", "xlsm", "rtf", "pdf"} or not _SHA256.fullmatch(source_sha256):
            raise OfficeConflictError
        with self._engine.begin() as connection:
            now = connection.execute(select(func.clock_timestamp())).scalar_one()
            deadline = now + timedelta(seconds=self._ttl_seconds)
            if expires_at is not None:
                deadline = min(deadline, expires_at)
            row = (
                connection.execute(
                    insert(office_reviews)
                    .values(
                        id=uuid.uuid4(),
                        owner_sub=owner_sub,
                        kind=kind,
                        state="found",
                        revision=1,
                        source_sha256=source_sha256,
                        profile=profile,
                        processing_profile=processing_profile,
                        catalog_version=catalog_version,
                        created_at=now,
                        expires_at=deadline,
                    )
                    .returning(office_reviews)
                )
                .mappings()
                .one()
            )
            return dict(row)

    def recent(self, owner_sub: str, *, limit: int = 100) -> list[dict[str, Any]]:
        """List live review rows for one owner, newest first."""
        if not 1 <= limit <= 500:
            msg = "Invalid page size"
            raise ValueError(msg)
        with self._engine.connect() as connection:
            rows = connection.execute(
                select(office_reviews)
                .where(
                    office_reviews.c.owner_sub == owner_sub,
                    office_reviews.c.deleted_at.is_(None),
                    office_reviews.c.expires_at > func.clock_timestamp(),
                )
                .order_by(office_reviews.c.created_at.desc(), office_reviews.c.id)
                .limit(limit)
            )
            return [dict(row) for row in rows.mappings()]

    def get(self, identifier: str, owner_sub: str) -> dict[str, Any]:
        """Read a live row while hiding whether another owner has its identifier."""
        with self._engine.connect() as connection:
            row = (
                connection.execute(select(office_reviews).where(*self._where(identifier, owner_sub)))
                .mappings()
                .one_or_none()
            )
        if row is None:
            raise OfficeNotFoundError
        return dict(row)

    def reserve(self, identifier: str, owner_sub: str, revision: int, operation: str) -> dict[str, Any]:
        """Fence one review or confirmation operation against concurrent requests."""
        if operation not in {"review", "confirm"}:
            raise OfficeConflictError
        with self._engine.begin() as connection:
            row = (
                connection.execute(select(office_reviews).where(*self._where(identifier, owner_sub)).with_for_update())
                .mappings()
                .one_or_none()
            )
            if row is None:
                raise OfficeNotFoundError
            if row["revision"] != revision or row["state"] not in (
                {"found", "error", "cancelled"} if operation == "review" else {"ready", "error"}
            ):
                raise OfficeConflictError
            if operation == "confirm" and not all(
                row[field] for field in ("normalized_sha256", "decisions_sha256", "engine_version", "converter_version")
            ):
                raise OfficeConflictError
            values: dict[str, Any] = {
                "operation_token": uuid.uuid4(),
                "operation_started_at": func.clock_timestamp(),
                "state": "queued",
                "error_code": None,
                "result_sha256": None,
                "confirmed_revision": None,
                f"{operation}_job_id": None,
            }
            if operation == "review":
                values.update(
                    normalized_sha256=None,
                    analysis_artifact=None,
                    analysis_sha256=None,
                    decisions_sha256=None,
                    engine_version=None,
                    converter_version=None,
                    confirm_job_id=None,
                )
            updated = (
                connection.execute(
                    update(office_reviews)
                    .where(office_reviews.c.id == row["id"])
                    .values(**values)
                    .returning(office_reviews)
                )
                .mappings()
                .one()
            )
            return dict(updated)

    def attach_job(self, identifier: str, owner_sub: str, token: str, job_id: str, operation: str) -> bool:
        """Attach an owner-matched durable job to the current reservation."""
        if operation not in {"review", "confirm"}:
            raise OfficeConflictError
        try:
            job_uuid = self.identity(job_id)
            token_uuid = self.identity(token)
        except OfficeNotFoundError:
            raise OfficeConflictError from None
        with self._engine.begin() as connection:
            linked = connection.execute(
                select(exists(select(jobs.c.id).where(jobs.c.id == job_uuid, jobs.c.owner_sub == owner_sub)))
            ).scalar_one()
            if not linked:
                raise OfficeConflictError
            result = connection.execute(
                update(office_reviews)
                .where(
                    *self._where(identifier, owner_sub),
                    office_reviews.c.operation_token == token_uuid,
                    office_reviews.c.state == "queued",
                )
                .values(**{f"{operation}_job_id": job_uuid})
            )
            return result.rowcount == 1

    def reviewed(
        self,
        identifier: str,
        owner_sub: str,
        token: str,
        job_id: str,
        *,
        normalized_sha256: str,
        analysis_artifact: str,
        analysis_sha256: str,
        decisions_sha256: str,
        engine_version: str,
        converter_version: str,
    ) -> bool:
        """Publish analysis metadata only after its current job succeeded."""
        if not all(_SHA256.fullmatch(value) for value in (normalized_sha256, analysis_sha256, decisions_sha256)):
            raise OfficeConflictError
        token_uuid = self.identity(token)
        job_uuid = self.identity(job_id)
        successful_job = exists(
            select(jobs.c.id).where(
                jobs.c.id == job_uuid,
                jobs.c.owner_sub == owner_sub,
                jobs.c.status == "succeeded",
            )
        )
        with self._engine.begin() as connection:
            result = connection.execute(
                update(office_reviews)
                .where(
                    *self._where(identifier, owner_sub),
                    office_reviews.c.operation_token == token_uuid,
                    office_reviews.c.review_job_id == job_uuid,
                    office_reviews.c.state.in_(("queued", "processing", "read")),
                    successful_job,
                )
                .values(
                    state="ready",
                    normalized_sha256=normalized_sha256,
                    analysis_artifact=analysis_artifact,
                    analysis_sha256=analysis_sha256,
                    decisions_sha256=decisions_sha256,
                    engine_version=engine_version,
                    converter_version=converter_version,
                    operation_token=None,
                    operation_started_at=None,
                )
            )
            return result.rowcount == 1

    def edit(self, identifier: str, owner_sub: str, revision: int, decisions_sha256: str) -> dict[str, Any]:
        """Advance the revision and revoke every previously published result."""
        if not _SHA256.fullmatch(decisions_sha256):
            raise OfficeConflictError
        with self._engine.begin() as connection:
            row = (
                connection.execute(select(office_reviews).where(*self._where(identifier, owner_sub)).with_for_update())
                .mappings()
                .one_or_none()
            )
            if row is None:
                raise OfficeNotFoundError
            if (
                row["revision"] != revision
                or (
                    row["state"] not in {"ready", "confirmed", "error"}
                    and not (row["state"] in {"queued", "processing", "read"} and row["confirm_job_id"])
                )
                or not row["normalized_sha256"]
            ):
                raise OfficeConflictError
            updated = (
                connection.execute(
                    update(office_reviews)
                    .where(office_reviews.c.id == row["id"], office_reviews.c.revision == revision)
                    .values(
                        revision=revision + 1,
                        decisions_sha256=decisions_sha256,
                        state="ready",
                        confirmed_revision=None,
                        result_sha256=None,
                        operation_token=None,
                        operation_started_at=None,
                        confirm_job_id=None,
                    )
                    .returning(office_reviews)
                )
                .mappings()
                .one()
            )
            return {**dict(updated), "revoked_result_sha256": row["result_sha256"]}

    def confirmed(
        self,
        identifier: str,
        owner_sub: str,
        token: str,
        job_id: str,
        revision: int,
        *,
        decisions_sha256: str,
        result_sha256: str,
        engine_version: str,
        converter_version: str,
    ) -> bool:
        """Make a result downloadable only for the current successful fenced job."""
        if not _SHA256.fullmatch(result_sha256) or not _SHA256.fullmatch(decisions_sha256):
            raise OfficeConflictError
        token_uuid = self.identity(token)
        job_uuid = self.identity(job_id)
        successful_job = exists(
            select(jobs.c.id).where(
                jobs.c.id == job_uuid,
                jobs.c.owner_sub == owner_sub,
                jobs.c.status == "succeeded",
            )
        )
        with self._engine.begin() as connection:
            result = connection.execute(
                update(office_reviews)
                .where(
                    *self._where(identifier, owner_sub),
                    office_reviews.c.operation_token == token_uuid,
                    office_reviews.c.confirm_job_id == job_uuid,
                    office_reviews.c.revision == revision,
                    office_reviews.c.decisions_sha256 == decisions_sha256,
                    office_reviews.c.engine_version == engine_version,
                    office_reviews.c.converter_version == converter_version,
                    successful_job,
                )
                .values(
                    state="confirmed",
                    confirmed_revision=revision,
                    result_sha256=result_sha256,
                    operation_token=None,
                    operation_started_at=None,
                )
            )
            return result.rowcount == 1

    def mark_failed(self, identifier: str, owner_sub: str, token: str, error_code: str) -> bool:
        """Record one fixed error code, never arbitrary parser text."""
        if error_code not in _ERROR_CODES:
            error_code = "processing_failed"
        token_uuid = self.identity(token)
        with self._engine.begin() as connection:
            result = connection.execute(
                update(office_reviews)
                .where(
                    *self._where(identifier, owner_sub),
                    office_reviews.c.operation_token == token_uuid,
                    office_reviews.c.state.in_(("queued", "processing", "read")),
                )
                .values(state="error", error_code=error_code, operation_token=None, operation_started_at=None)
            )
            return result.rowcount == 1

    def expire_unattached(self, identifier: str, owner_sub: str, token: str) -> bool:
        """Fail a stale reservation only if its job is still unattached."""
        token_uuid = self.identity(token)
        with self._engine.begin() as connection:
            now = connection.execute(select(func.clock_timestamp())).scalar_one()
            cutoff = now - timedelta(seconds=self._reservation_timeout)
            result = connection.execute(
                update(office_reviews)
                .where(
                    *self._where(identifier, owner_sub),
                    office_reviews.c.operation_token == token_uuid,
                    office_reviews.c.state == "queued",
                    office_reviews.c.operation_started_at <= cutoff,
                    or_(
                        (office_reviews.c.normalized_sha256.is_(None)) & (office_reviews.c.review_job_id.is_(None)),
                        (office_reviews.c.normalized_sha256.is_not(None)) & (office_reviews.c.confirm_job_id.is_(None)),
                    ),
                )
                .values(state="error", error_code="queue_unavailable", operation_token=None, operation_started_at=None)
            )
            return result.rowcount == 1

    def download(
        self,
        identifier: str,
        owner_sub: str,
        *,
        engine_version: str,
        converter_version: str,
    ) -> dict[str, Any]:
        """Return metadata for the exact current confirmed revision only."""
        with self._engine.connect() as connection:
            row = (
                connection.execute(
                    select(office_reviews).where(
                        *self._where(identifier, owner_sub),
                        office_reviews.c.state == "confirmed",
                        office_reviews.c.confirmed_revision == office_reviews.c.revision,
                        office_reviews.c.result_sha256.is_not(None),
                        office_reviews.c.engine_version == engine_version,
                        office_reviews.c.converter_version == converter_version,
                    )
                )
                .mappings()
                .one_or_none()
            )
        if row is None:
            raise OfficeConflictError
        return dict(row)

    def soft_delete(self, identifier: str, owner_sub: str) -> str | None:
        """Revoke a row before artifact deletion and return its current token."""
        with self._engine.begin() as connection:
            row = (
                connection.execute(select(office_reviews).where(*self._where(identifier, owner_sub)).with_for_update())
                .mappings()
                .one_or_none()
            )
            if row is None:
                raise OfficeNotFoundError
            connection.execute(
                update(office_reviews)
                .where(office_reviews.c.id == row["id"])
                .values(
                    state="cancelled",
                    operation_token=None,
                    operation_started_at=None,
                    deleted_at=func.clock_timestamp(),
                )
            )
            return str(row["operation_token"]) if row["operation_token"] else None

    def expired(self, *, limit: int = 100, as_of: datetime | None = None) -> list[dict[str, Any]]:
        """Select a bounded cleanup page without loading live document rows."""
        if not 1 <= limit <= 500:
            msg = "Invalid page size"
            raise ValueError(msg)
        cutoff = as_of or datetime.now(UTC)
        with self._engine.begin() as connection:
            rows = connection.execute(
                select(office_reviews)
                .where(office_reviews.c.expires_at <= cutoff, office_reviews.c.deleted_at.is_(None))
                .order_by(office_reviews.c.expires_at, office_reviews.c.id)
                .limit(limit)
                .with_for_update(skip_locked=True)
            )
            return [dict(row) for row in rows.mappings()]

    def mark_expired_deleted(self, identifiers: list[str], *, as_of: datetime) -> list[str]:
        """Fence cleanup by the captured deadline so newer work is untouched."""
        ids = [self.identity(identifier) for identifier in identifiers]
        if not ids:
            return []
        with self._engine.begin() as connection:
            rows = connection.execute(
                update(office_reviews)
                .where(
                    office_reviews.c.id.in_(ids),
                    office_reviews.c.expires_at <= as_of,
                    office_reviews.c.deleted_at.is_(None),
                )
                .values(
                    state="cancelled",
                    operation_token=None,
                    operation_started_at=None,
                    deleted_at=func.clock_timestamp(),
                )
                .returning(office_reviews.c.id)
            )
            return [str(row.id) for row in rows]

    def cleanup_candidates(self, *, limit: int = 100) -> list[dict[str, Any]]:
        """Revoke a bounded page of expired or explicitly deleted reviews."""
        if not 1 <= limit <= 500:
            msg = "Invalid page size"
            raise ValueError(msg)
        with self._engine.begin() as connection:
            now = connection.execute(select(func.clock_timestamp())).scalar_one()
            rows = (
                connection.execute(
                    select(office_reviews)
                    .where(or_(office_reviews.c.deleted_at.is_not(None), office_reviews.c.expires_at <= now))
                    .order_by(office_reviews.c.expires_at, office_reviews.c.id)
                    .limit(limit)
                    .with_for_update(skip_locked=True)
                )
                .mappings()
                .all()
            )
            identifiers = [row["id"] for row in rows if row["deleted_at"] is None]
            if identifiers:
                connection.execute(
                    update(office_reviews)
                    .where(office_reviews.c.id.in_(identifiers), office_reviews.c.expires_at <= now)
                    .values(state="cancelled", operation_token=None, operation_started_at=None, deleted_at=now)
                )
            return [dict(row) for row in rows]

    def purge_deleted(self, identifier: str, owner_sub: str) -> bool:
        """Remove a revoked ledger row after its artifacts are gone."""
        with self._engine.begin() as connection:
            result = connection.execute(
                delete(office_reviews).where(
                    office_reviews.c.id == self.identity(identifier),
                    office_reviews.c.owner_sub == owner_sub,
                    office_reviews.c.deleted_at.is_not(None),
                )
            )
            return result.rowcount == 1
