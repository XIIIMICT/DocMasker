"""Track aggregate admission and physical slot ownership across API and worker processes."""

import sqlalchemy as sa
from alembic import op

revision = "0013_processing_reservations"
down_revision = "0012_processing_lane"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for column in ("review_job_id", "confirm_job_id"):
        op.create_index(
            f"ix_office_reviews_{column}", "office_reviews", [column], postgresql_where=sa.column(column).is_not(None)
        )
    op.add_column("jobs", sa.Column("native_wait_started_at", sa.DateTime(timezone=True)))
    op.create_table(
        "processing_reservations",
        sa.Column("token", sa.Uuid(), primary_key=True),
        sa.Column("job_lease_token", sa.Uuid()),
        sa.Column("job_id", sa.Uuid()),
        sa.Column("family", sa.Text(), nullable=False),
        sa.Column("profile", sa.Text(), nullable=False),
        sa.Column("lane", sa.Text(), nullable=False),
        sa.Column("format_group", sa.Text(), nullable=False),
        sa.Column("slot", sa.SmallInteger(), nullable=False),
        sa.Column("cpu_millis", sa.Integer(), nullable=False),
        sa.Column("memory_mb", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("family", "profile", "slot", name="uq_processing_slot"),
    )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM processing_reservations)")):
        message = "Drain and reconcile processing reservations before downgrading."
        raise RuntimeError(message)
    for column in ("review_job_id", "confirm_job_id"):
        op.drop_index(f"ix_office_reviews_{column}", table_name="office_reviews")
    op.drop_column("jobs", "native_wait_started_at")
    op.drop_table("processing_reservations")
