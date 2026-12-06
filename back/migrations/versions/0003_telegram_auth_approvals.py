"""Persist approved Telegram identities and first-login requests."""

import sqlalchemy as sa
from alembic import op

revision = "0003_telegram_auth_approvals"
down_revision = "0002_review_docx_job"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "auth_accounts",
        sa.Column("telegram_id", sa.Text(), primary_key=True),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("request_id", sa.Uuid(), nullable=False, unique=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("notified_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('pending','approved','rejected')", name="ck_auth_accounts_status"),
    )
    op.create_index("ix_auth_accounts_request", "auth_accounts", ["request_id"])


def downgrade() -> None:
    op.drop_table("auth_accounts")
