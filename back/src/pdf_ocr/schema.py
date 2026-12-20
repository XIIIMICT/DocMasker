"""Owner-scoped metadata pointing to a private, versioned PDF draft."""

import sqlalchemy as sa

from src.jobs.schema import metadata

pdf_drafts = sa.Table(
    "pdf_drafts",
    metadata,
    sa.Column("job_id", sa.Uuid(), sa.ForeignKey("jobs.id", ondelete="CASCADE"), primary_key=True),
    sa.Column("owner_sub", sa.String(255), nullable=False),
    sa.Column("revision", sa.Integer(), nullable=False),
    sa.Column("draft_digest", sa.String(64), nullable=False),
    sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("revision > 0", name="ck_pdf_drafts_revision_positive"),
    sa.Index("ix_pdf_drafts_owner", "owner_sub", "job_id"),
)
