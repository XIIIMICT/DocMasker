"""Persist the minimum protection of an Office review."""

import sqlalchemy as sa
from alembic import op

revision = "0007_processing_profile"
down_revision = "0006_office_reservation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("office_reviews", sa.Column("processing_profile", sa.Text(), nullable=False, server_default="basic"))
    op.create_check_constraint(
        "ck_office_reviews_processing_profile", "office_reviews", "processing_profile IN ('basic','enhanced','strict')"
    )


def downgrade() -> None:
    op.drop_constraint("ck_office_reviews_processing_profile", "office_reviews", type_="check")
    op.drop_column("office_reviews", "processing_profile")
