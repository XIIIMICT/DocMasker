"""Allow durable XLSX review jobs with progress reporting."""

from alembic import op

revision = "0004_xlsx_review_job"
down_revision = "0003_telegram_auth_approvals"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint(
        "ck_jobs_kind",
        "jobs",
        "kind IN ('mask_text','mask_file','unmask_text','unmask_file','review_docx','apply_review','review_xlsx')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint(
        "ck_jobs_kind",
        "jobs",
        "kind IN ('mask_text','mask_file','unmask_text','unmask_file','review_docx','apply_review')",
    )
