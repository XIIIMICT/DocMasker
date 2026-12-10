"""Allow opt-in raster PDF export and recovery in the fenced queue."""

from alembic import op

revision = "0008_pdf_recovery_jobs"
down_revision = "0007_document_ownership"
branch_labels = None
depends_on = None
_BASE = "'mask_text','mask_file','unmask_text','unmask_file','review_docx','apply_review','review_xlsx','review_pdf','review_pdf_docx'"


def upgrade() -> None:
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint("ck_jobs_kind", "jobs", f"kind IN ({_BASE},'apply_pdf','restore_pdf')")


def downgrade() -> None:
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint("ck_jobs_kind", "jobs", f"kind IN ({_BASE})")
