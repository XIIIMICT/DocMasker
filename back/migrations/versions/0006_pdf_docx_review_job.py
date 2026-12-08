"""Allow editable scanned-PDF to DOCX review jobs."""

from alembic import op

revision = "0006_pdf_docx_review_job"
down_revision = "0005_pdf_ocr_review_job"
branch_labels = None
depends_on = None
_BASE = "'mask_text','mask_file','unmask_text','unmask_file','review_docx','apply_review','review_xlsx','review_pdf'"


def upgrade() -> None:
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint("ck_jobs_kind", "jobs", f"kind IN ({_BASE},'review_pdf_docx')")


def downgrade() -> None:
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint("ck_jobs_kind", "jobs", f"kind IN ({_BASE})")
