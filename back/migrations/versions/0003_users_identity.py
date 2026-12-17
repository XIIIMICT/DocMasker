"""Add Keycloak-linked users for authenticated sessions."""

import sqlalchemy as sa
from alembic import op

revision = "0003_users_identity"
down_revision = "0002_staging_recovery"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("oidc_sub", sa.String(length=255), nullable=False),
        sa.Column("preferred_username", sa.String(length=255), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("email_verified", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("role", sa.Text(), server_default="user", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("email = lower(email)", name="ck_users_email_lowercase"),
        sa.CheckConstraint("role IN ('user','admin')", name="ck_users_role"),
        sa.PrimaryKeyConstraint("email", name="pk_users"),
        sa.UniqueConstraint("oidc_sub", name="uq_users_oidc_sub"),
    )


def downgrade() -> None:
    op.drop_table("users")
