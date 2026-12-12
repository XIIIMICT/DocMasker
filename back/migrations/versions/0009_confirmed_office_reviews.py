"""Persist source/decision-bound Office confirmations without document contents."""

import sqlalchemy as sa
from alembic import op

revision = "0009_confirmed_office_reviews"
down_revision = "0008_pdf_recovery_jobs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint(
        "ck_jobs_kind",
        "jobs",
        "kind IN ('mask_text','mask_file','unmask_text','unmask_file','review_docx','apply_review','review_xlsx','review_pdf','review_pdf_docx','apply_pdf','restore_pdf','office_review','office_confirm','restore_original')",
    )
    op.create_table(
        "office_reviews",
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
    )
    op.create_index("ix_office_reviews_owner", "office_reviews", ["owner_id"])
    op.create_index("ix_office_reviews_expiry", "office_reviews", ["expires_at"])


def downgrade() -> None:
    op.drop_table("office_reviews")
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint(
        "ck_jobs_kind",
        "jobs",
        "kind IN ('mask_text','mask_file','unmask_text','unmask_file','review_docx','apply_review','review_xlsx','review_pdf','review_pdf_docx','apply_pdf','restore_pdf')",
    )
