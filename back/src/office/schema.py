"""Owner-scoped metadata for confirmed document reviews and batches."""

import sqlalchemy as sa

from src.jobs.schema import metadata

office_reviews = sa.Table(
    "office_reviews",
    metadata,
    sa.Column("id", sa.Uuid(), primary_key=True),
    sa.Column("owner_sub", sa.String(255), nullable=False),
    sa.Column("kind", sa.Text(), nullable=False),
    sa.Column("state", sa.Text(), nullable=False, server_default="found"),
    sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
    sa.Column("source_sha256", sa.String(64), nullable=False),
    sa.Column("normalized_sha256", sa.String(64)),
    sa.Column("analysis_artifact", sa.Text()),
    sa.Column("analysis_sha256", sa.String(64)),
    sa.Column("profile", sa.JSON(none_as_null=True)),
    sa.Column("processing_profile", sa.Text(), nullable=False, server_default="basic"),
    sa.Column("catalog_version", sa.Text()),
    sa.Column("decisions_sha256", sa.String(64)),
    sa.Column("engine_version", sa.Text()),
    sa.Column("converter_version", sa.Text()),
    sa.Column("operation_token", sa.Uuid()),
    sa.Column("operation_started_at", sa.DateTime(timezone=True)),
    sa.Column("review_job_id", sa.Uuid()),
    sa.Column("confirm_job_id", sa.Uuid()),
    sa.Column("confirmed_revision", sa.Integer()),
    sa.Column("result_sha256", sa.String(64)),
    sa.Column("error_code", sa.Text()),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("deleted_at", sa.DateTime(timezone=True)),
    sa.CheckConstraint("length(owner_sub) > 0", name="ck_office_reviews_owner_sub_nonempty"),
    sa.CheckConstraint("kind IN ('docx','xlsx','rtf','xlsm','pdf')", name="ck_office_reviews_kind"),
    sa.CheckConstraint(
        "state IN ('found','queued','processing','read','ready','confirmed','error','skipped','cancelled')",
        name="ck_office_reviews_state",
    ),
    sa.CheckConstraint("revision > 0", name="ck_office_reviews_revision_positive"),
    sa.CheckConstraint(
        "processing_profile IN ('basic','enhanced','strict')", name="ck_office_reviews_processing_profile"
    ),
    sa.Index("ix_office_reviews_owner_expiry", "owner_sub", "expires_at"),
    sa.Index("ix_office_reviews_cleanup", "expires_at", "deleted_at"),
)

office_batches = sa.Table(
    "office_batches",
    metadata,
    sa.Column("id", sa.Uuid(), primary_key=True),
    sa.Column("owner_sub", sa.String(255), nullable=False),
    sa.Column("job_id", sa.Uuid()),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("deleted_at", sa.DateTime(timezone=True)),
    sa.CheckConstraint("length(owner_sub) > 0", name="ck_office_batches_owner_sub_nonempty"),
    sa.Index("ix_office_batches_owner_expiry", "owner_sub", "expires_at"),
    sa.Index("ix_office_batches_cleanup", "expires_at", "deleted_at"),
)
