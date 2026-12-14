"""Cap existing Office deadlines without extending a shorter one."""

from alembic import op

revision = "0011_office_retention"
down_revision = "0010_office_batch_jobs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("office_reviews", "office_batches"):
        op.execute(
            f"UPDATE {table} SET expires_at = created_at + interval '2 hours' "  # noqa: S608
            "WHERE expires_at > created_at + interval '2 hours'"
        )


def downgrade() -> None:
    """Never re-open expired records on rollback."""
