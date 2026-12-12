"""Add owner-scoped batch metadata and a durable inventory operation."""

import sqlalchemy as sa
from alembic import op

revision = "0010_office_batch_jobs"
down_revision = "0009_confirmed_office_reviews"
branch_labels = None
depends_on = None

_OLD = "'mask_text','mask_file','unmask_text','unmask_file','review_docx','apply_review','review_xlsx','review_pdf','review_pdf_docx','apply_pdf','restore_pdf','office_review','office_confirm','restore_original'"


def upgrade() -> None:
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint("ck_jobs_kind", "jobs", f"kind IN ({_OLD},'office_batch')")
    op.create_table(
        "office_batches",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.Text(), nullable=False),
        sa.Column("job_id", sa.Uuid()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_office_batches_owner", "office_batches", ["owner_id"])


def downgrade() -> None:
    op.drop_table("office_batches")
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint("ck_jobs_kind", "jobs", f"kind IN ({_OLD})")
