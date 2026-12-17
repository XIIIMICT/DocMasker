"""Database schema for Keycloak-linked application users."""

from typing import Literal

import sqlalchemy as sa
from sqlalchemy import MetaData, Table

ThemePreference = Literal["system", "light", "dark"]

metadata = MetaData()

users: Table = sa.Table(
    "users",
    metadata,
    sa.Column("email", sa.String(320), primary_key=True),
    sa.Column("oidc_sub", sa.String(255), nullable=False, unique=True),
    sa.Column("preferred_username", sa.String(255), nullable=False),
    sa.Column("name", sa.String(255), nullable=False),
    sa.Column("email_verified", sa.Boolean(), nullable=False, server_default=sa.false()),
    sa.Column("theme", sa.String(16), nullable=False, server_default="system"),
    sa.Column("role", sa.Text(), nullable=False, server_default="user"),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    sa.CheckConstraint("email = lower(email)", name="ck_users_email_lowercase"),
    sa.CheckConstraint("theme IN ('system','light','dark')", name="ck_users_theme"),
    sa.CheckConstraint("role IN ('user','admin')", name="ck_users_role"),
)
