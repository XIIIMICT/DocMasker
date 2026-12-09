"""Add revocable document sessions and durable artifact ownership."""

import sqlalchemy as sa
from alembic import op

revision = "0007_document_ownership"
down_revision = "0006_pdf_docx_review_job"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("jobs", sa.Column("owner_id", sa.Text(), nullable=True))
    op.create_index("ix_jobs_owner", "jobs", ["owner_id"])
    op.create_table(
        "auth_sessions",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.Text(), nullable=False),
        sa.Column("provider", sa.Text(), nullable=False),
        sa.Column("account_id", sa.Text(), sa.ForeignKey("auth_accounts.telegram_id")),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("provider IN ('telegram','temporary')", name="ck_auth_sessions_provider"),
        sa.CheckConstraint("role IN ('operator','admin')", name="ck_auth_sessions_role"),
    )
    op.create_index("ix_auth_sessions_expiry", "auth_sessions", ["expires_at"])
    op.create_index("ix_auth_sessions_created", "auth_sessions", ["created_at"])


def downgrade() -> None:
    op.drop_table("auth_sessions")
    op.drop_index("ix_jobs_owner", "jobs")
    op.drop_column("jobs", "owner_id")
