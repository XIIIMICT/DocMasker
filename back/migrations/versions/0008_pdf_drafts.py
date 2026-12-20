"""Keep PDF draft pointers separate from private draft contents."""

import sqlalchemy as sa
from alembic import op

revision = "0008_pdf_drafts"
down_revision = "0007_processing_profile"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "pdf_drafts",
        sa.Column("job_id", sa.Uuid(), sa.ForeignKey("jobs.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("owner_sub", sa.String(255), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("draft_digest", sa.String(64), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("revision > 0", name="ck_pdf_drafts_revision_positive"),
    )
    op.create_index("ix_pdf_drafts_owner", "pdf_drafts", ["owner_sub", "job_id"])


def downgrade() -> None:
    op.drop_table("pdf_drafts")
