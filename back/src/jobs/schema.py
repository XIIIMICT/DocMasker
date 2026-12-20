"""
SQLAlchemy schema for the PostgreSQL job store (ADR-0003, Phase 1).

One `MetaData` is shared by Alembic (`migrations/env.py`) and the repository,
so the migration and the ORM/Core queries cannot drift. The jobs table carries
no PII, keys YAML, entity values, raw exception text or user filenames — those
live in private staged artifacts keyed by opaque job ids. A separate auth
table stores only numeric Telegram IDs and approval state.
"""

import sqlalchemy as sa
from sqlalchemy import MetaData, Table

metadata = MetaData()

STATUSES = (
    "staging",
    "queued",
    "running",
    "cancelling",
    "succeeded",
    "failed",
    "cancelled",
    "expired",
)
KINDS = (
    "mask_text",
    "mask_file",
    "unmask_text",
    "unmask_file",
    "review_docx",
    "apply_review",
    "review_xlsx",
    "review_pdf",
    "review_pdf_docx",
    "apply_pdf",
    "restore_pdf",
    "office_review",
    "office_confirm",
    "restore_original",
    "office_batch",
)

#: Allowed transitions (brief §3.2). Enforced centrally by the repository;
#: the DB CHECK constraint only guards the status vocabulary itself.
ALLOWED_TRANSITIONS: dict[str, frozenset[str]] = {
    "staging": frozenset({"queued", "failed"}),
    "queued": frozenset({"running", "cancelled", "expired", "failed"}),
    "running": frozenset({"running", "cancelling", "succeeded", "queued", "failed", "cancelled"}),
    "cancelling": frozenset({"cancelled", "queued", "failed"}),
    "succeeded": frozenset({"expired"}),
    "failed": frozenset({"expired"}),
    "cancelled": frozenset({"expired"}),
    "expired": frozenset(),
}

jobs: Table = sa.Table(
    "jobs",
    metadata,
    sa.Column("id", sa.Uuid(), primary_key=True),
    sa.Column("owner_id", sa.Text()),
    sa.Column("kind", sa.Text(), nullable=False),
    sa.Column("processing_lane", sa.Text(), nullable=False, server_default="shared"),
    sa.Column("processing_policy", sa.JSON(none_as_null=True)),
    sa.Column("status", sa.Text(), nullable=False),
    sa.Column("phase", sa.Text(), nullable=False),
    sa.Column("progress", sa.Integer(), nullable=False, server_default="0"),
    sa.Column("attempt", sa.Integer(), nullable=False, server_default="0"),
    sa.Column("max_attempts", sa.Integer(), nullable=False, server_default="3"),
    sa.Column("worker_id", sa.Text()),
    sa.Column("lease_token", sa.Uuid()),
    sa.Column("lease_until", sa.DateTime(timezone=True)),
    sa.Column("heartbeat_at", sa.DateTime(timezone=True)),
    sa.Column("started_at", sa.DateTime(timezone=True)),
    sa.Column("finished_at", sa.DateTime(timezone=True)),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("cancel_requested_at", sa.DateTime(timezone=True)),
    sa.Column("queue_expires_at", sa.DateTime(timezone=True)),
    sa.Column("result_expires_at", sa.DateTime(timezone=True)),
    sa.Column("expires_at", sa.DateTime(timezone=True)),
    sa.Column("input_artifact", sa.Text()),
    sa.Column("keys_artifact", sa.Text()),
    sa.Column("result_artifact", sa.Text()),
    sa.Column("cache_key", sa.Text()),
    sa.Column("error_code", sa.Text()),
    sa.Column("native_wait_started_at", sa.DateTime(timezone=True)),
    sa.Column("next_attempt_at", sa.DateTime(timezone=True)),
    sa.CheckConstraint(f"kind IN {KINDS}", name="ck_jobs_kind"),
    sa.CheckConstraint("processing_lane IN ('shared','enhanced')", name="ck_jobs_processing_lane"),
    sa.CheckConstraint(
        "status IN ('staging','queued','running','cancelling','succeeded','failed','cancelled','expired')",
        name="ck_jobs_status",
    ),
    sa.Index("ix_jobs_queue", "status", "created_at"),
    sa.Index("ix_jobs_processing_lane", "processing_lane", "status", "created_at"),
    sa.Index("ix_jobs_lease", "status", "lease_until"),
    sa.Index("ix_jobs_expiry", "result_expires_at"),
    sa.Index("ix_jobs_owner", "owner_id"),
)

# Authentication state contains Telegram numeric identifiers only. Document
# contents, Telegram names and login tokens are never stored in this table.
auth_accounts: Table = sa.Table(
    "auth_accounts",
    metadata,
    sa.Column("telegram_id", sa.Text(), primary_key=True),
    sa.Column("status", sa.Text(), nullable=False),
    sa.Column("request_id", sa.Uuid(), nullable=False, unique=True),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("notified_at", sa.DateTime(timezone=True)),
    sa.CheckConstraint("status IN ('pending','approved','rejected')", name="ck_auth_accounts_status"),
    sa.Index("ix_auth_accounts_request", "request_id"),
)

auth_sessions: Table = sa.Table(
    "auth_sessions",
    metadata,
    sa.Column("id", sa.Uuid(), primary_key=True),
    sa.Column("owner_id", sa.Text(), nullable=False),
    sa.Column("provider", sa.Text(), nullable=False),
    sa.Column("account_id", sa.Text(), sa.ForeignKey("auth_accounts.telegram_id")),
    sa.Column("role", sa.Text(), nullable=False),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("revoked_at", sa.DateTime(timezone=True)),
    sa.CheckConstraint("provider IN ('telegram','temporary')", name="ck_auth_sessions_provider"),
    sa.CheckConstraint("role IN ('operator','admin')", name="ck_auth_sessions_role"),
    sa.Index("ix_auth_sessions_expiry", "expires_at"),
    sa.Index("ix_auth_sessions_created", "created_at"),
)

# Exact-original reviews contain only hashes, opaque IDs and state. Decisions,
# filenames, source text and encrypted recovery capsules live in private files.
office_reviews: Table = sa.Table(
    "office_reviews",
    metadata,
    sa.Column("id", sa.Uuid(), primary_key=True),
    sa.Column("owner_id", sa.Text(), nullable=False),
    sa.Column("kind", sa.Text(), nullable=False),
    sa.Column("state", sa.Text(), nullable=False, server_default="found"),
    sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
    sa.Column("source_sha256", sa.Text(), nullable=False),
    sa.Column("normalized_sha256", sa.Text()),
    sa.Column("decisions_sha256", sa.Text()),
    sa.Column("engine_version", sa.Text()),
    sa.Column("converter_version", sa.Text()),
    sa.Column("operation_token", sa.Uuid()),
    sa.Column("review_job_id", sa.Uuid()),
    sa.Column("confirm_job_id", sa.Uuid()),
    sa.Index(
        "ix_office_reviews_review_job_id", "review_job_id", postgresql_where=sa.column("review_job_id").is_not(None)
    ),
    sa.Index(
        "ix_office_reviews_confirm_job_id", "confirm_job_id", postgresql_where=sa.column("confirm_job_id").is_not(None)
    ),
    sa.Column("confirmed_revision", sa.Integer()),
    sa.Column("result_sha256", sa.Text()),
    sa.Column("error_code", sa.Text()),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("deleted_at", sa.DateTime(timezone=True)),
    sa.CheckConstraint("kind IN ('docx','xlsx','rtf','xlsm','pdf')", name="ck_office_review_kind"),
    sa.CheckConstraint(
        "state IN ('found','queued','processing','read','ready','confirmed','error','skipped','cancelled')",
        name="ck_office_review_state",
    ),
    sa.Index("ix_office_reviews_owner", "owner_id"),
    sa.Index("ix_office_reviews_expiry", "expires_at"),
)

office_batches: Table = sa.Table(
    "office_batches",
    metadata,
    sa.Column("id", sa.Uuid(), primary_key=True),
    sa.Column("owner_id", sa.Text(), nullable=False),
    sa.Column("job_id", sa.Uuid()),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("deleted_at", sa.DateTime(timezone=True)),
    sa.Index("ix_office_batches_owner", "owner_id"),
)

processing_reservations: Table = sa.Table(
    "processing_reservations",
    metadata,
    sa.Column("token", sa.Uuid(), primary_key=True),
    sa.Column("job_lease_token", sa.Uuid()),
    sa.Column("job_id", sa.Uuid()),
    sa.Column("family", sa.Text(), nullable=False),
    sa.Column("profile", sa.Text(), nullable=False),
    sa.Column("lane", sa.Text(), nullable=False),
    sa.Column("format_group", sa.Text(), nullable=False),
    sa.Column("slot", sa.SmallInteger(), nullable=False),
    sa.Column("cpu_millis", sa.Integer(), nullable=False),
    sa.Column("memory_mb", sa.Integer(), nullable=False),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    sa.UniqueConstraint("family", "profile", "slot", name="uq_processing_slot"),
)
