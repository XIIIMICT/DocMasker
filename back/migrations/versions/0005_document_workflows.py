"""Add owner-scoped document workflow metadata and processing lanes."""

import sqlalchemy as sa
from alembic import op

revision = "0005_document_workflows"
down_revision = "0004_job_ownership"
branch_labels = None
depends_on = None

_KINDS = (
    "'mask_text','mask_file','unmask_text','unmask_file','review_docx','apply_review','review_xlsx',"
    "'review_pdf','review_pdf_docx','apply_pdf','restore_pdf','office_review','office_confirm',"
    "'restore_original','office_batch'"
)


def upgrade() -> None:
    op.add_column("jobs", sa.Column("processing_lane", sa.Text(), server_default="shared", nullable=False))
    op.add_column("jobs", sa.Column("processing_policy", sa.JSON(none_as_null=True), nullable=True))
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint("ck_jobs_kind", "jobs", f"kind IN ({_KINDS})")
    op.create_check_constraint("ck_jobs_processing_lane", "jobs", "processing_lane IN ('shared','enhanced')")
    op.create_index("ix_jobs_processing_lane", "jobs", ["processing_lane", "status", "created_at"])

    op.create_table(
        "office_reviews",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("owner_sub", sa.String(length=255), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("state", sa.Text(), server_default="found", nullable=False),
        sa.Column("revision", sa.Integer(), server_default="1", nullable=False),
        sa.Column("source_sha256", sa.String(length=64), nullable=False),
        sa.Column("normalized_sha256", sa.String(length=64)),
        sa.Column("analysis_artifact", sa.Text()),
        sa.Column("analysis_sha256", sa.String(length=64)),
        sa.Column("profile", sa.JSON(none_as_null=True)),
        sa.Column("catalog_version", sa.Text()),
        sa.Column("decisions_sha256", sa.String(length=64)),
        sa.Column("engine_version", sa.Text()),
        sa.Column("converter_version", sa.Text()),
        sa.Column("operation_token", sa.Uuid()),
        sa.Column("review_job_id", sa.Uuid()),
        sa.Column("confirm_job_id", sa.Uuid()),
        sa.Column("confirmed_revision", sa.Integer()),
        sa.Column("result_sha256", sa.String(length=64)),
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
        sa.PrimaryKeyConstraint("id", name="pk_office_reviews"),
    )
    op.create_index("ix_office_reviews_owner_expiry", "office_reviews", ["owner_sub", "expires_at"])
    op.create_index("ix_office_reviews_cleanup", "office_reviews", ["expires_at", "deleted_at"])

    op.create_table(
        "office_batches",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("owner_sub", sa.String(length=255), nullable=False),
        sa.Column("job_id", sa.Uuid()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("length(owner_sub) > 0", name="ck_office_batches_owner_sub_nonempty"),
        sa.PrimaryKeyConstraint("id", name="pk_office_batches"),
    )
    op.create_index("ix_office_batches_owner_expiry", "office_batches", ["owner_sub", "expires_at"])
    op.create_index("ix_office_batches_cleanup", "office_batches", ["expires_at", "deleted_at"])


def downgrade() -> None:
    op.drop_table("office_batches")
    op.drop_table("office_reviews")
    op.drop_index("ix_jobs_processing_lane", table_name="jobs")
    op.drop_constraint("ck_jobs_processing_lane", "jobs", type_="check")
    op.drop_constraint("ck_jobs_kind", "jobs", type_="check")
    op.create_check_constraint("ck_jobs_kind", "jobs", "kind IN ('mask_text','mask_file','unmask_text','unmask_file')")
    op.drop_column("jobs", "processing_policy")
    op.drop_column("jobs", "processing_lane")
