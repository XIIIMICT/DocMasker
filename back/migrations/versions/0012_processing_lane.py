"""Separate the enhanced worker queue without moving existing jobs."""

import sqlalchemy as sa
from alembic import op

revision = "0012_processing_lane"
down_revision = "0011_office_retention"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("jobs", sa.Column("processing_lane", sa.Text(), nullable=False, server_default="shared"))
    op.add_column("jobs", sa.Column("processing_policy", sa.JSON(none_as_null=True)))
    op.create_check_constraint("ck_jobs_processing_lane", "jobs", "processing_lane IN ('shared','enhanced')")
    op.create_index("ix_jobs_processing_lane", "jobs", ["processing_lane", "status", "created_at"])


def downgrade() -> None:
    if (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT EXISTS (SELECT 1 FROM jobs WHERE processing_policy IS NOT NULL "
                "AND status IN ('staging','queued','running','cancelling'))"
            )
        )
        .scalar_one()
    ):
        message = "Drain or cancel active profiled jobs before downgrading."
        raise RuntimeError(message)
    op.drop_index("ix_jobs_processing_lane", table_name="jobs")
    op.drop_constraint("ck_jobs_processing_lane", "jobs", type_="check")
    op.drop_column("jobs", "processing_policy")
    op.drop_column("jobs", "processing_lane")
