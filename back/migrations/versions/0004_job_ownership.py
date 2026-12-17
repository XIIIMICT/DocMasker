"""Scope durable jobs to their authenticated owner."""

import sqlalchemy as sa
from alembic import op

revision = "0004_job_ownership"
down_revision = "0003_users_identity"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Existing rows stay NULL and are never assigned to the first user.
    op.add_column("jobs", sa.Column("owner_sub", sa.String(length=255), nullable=True))
    op.create_check_constraint("ck_jobs_owner_sub_nonempty", "jobs", "owner_sub IS NULL OR length(owner_sub) > 0")
    op.create_index("ix_jobs_owner_queue", "jobs", ["owner_sub", "status", "created_at"])
    op.create_index("ix_jobs_owner_expiry", "jobs", ["owner_sub", "result_expires_at"])


def downgrade() -> None:
    op.drop_index("ix_jobs_owner_expiry", table_name="jobs")
    op.drop_index("ix_jobs_owner_queue", table_name="jobs")
    op.drop_constraint("ck_jobs_owner_sub_nonempty", "jobs", type_="check")
    op.drop_column("jobs", "owner_sub")
