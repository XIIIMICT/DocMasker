"""Allow durable DOCX review jobs."""

from alembic import op

revision = "0002_review_docx_job"
down_revision = "0001_jobs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint(
        "ck_jobs_kind",
        "jobs",
        "kind IN ('mask_text','mask_file','unmask_text','unmask_file','review_docx','apply_review')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint(
        "ck_jobs_kind",
        "jobs",
        "kind IN ('mask_text','mask_file','unmask_text','unmask_file')",
    )
