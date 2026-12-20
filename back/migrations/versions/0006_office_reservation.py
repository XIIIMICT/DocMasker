"""Track when an Office operation reserved its queue slot."""

import sqlalchemy as sa
from alembic import op

revision = "0006_office_reservation"
down_revision = "3248fa2b6afd"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("office_reviews", sa.Column("operation_started_at", sa.DateTime(timezone=True)))
    op.execute("UPDATE office_reviews SET operation_started_at = clock_timestamp() WHERE operation_token IS NOT NULL")


def downgrade() -> None:
    op.drop_column("office_reviews", "operation_started_at")
