"""Alembic environment for DocMasker (PostgreSQL, sync psycopg 3 driver)."""

from logging.config import fileConfig
from typing import Literal

from alembic import context
from sqlalchemy import create_engine, pool
from sqlalchemy.schema import SchemaItem

from src.auth.schema import metadata as auth_metadata
from src.config import get_settings
from src.jobs.schema import metadata
from src.office import schema as office_schema  # noqa: F401 - registers tables in shared metadata
from src.pdf_ocr import schema as pdf_schema  # noqa: F401 - registers private draft metadata

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = (metadata, auth_metadata)
APP_TABLE_NAMES = frozenset(table.name for item in target_metadata for table in item.tables.values())


def include_object(
    obj: SchemaItem,
    name: str | None,
    type_: Literal[
        "schema",
        "table",
        "column",
        "index",
        "unique_constraint",
        "foreign_key_constraint",
        "check_constraint",
    ],
    _reflected: bool,
    _compare_to: SchemaItem | None,
) -> bool:
    """Keep autogenerate scoped to DocMasker's tables in shared local databases."""
    if type_ == "table":
        return name is not None and name in APP_TABLE_NAMES
    table = getattr(obj, "table", None)
    return table is None or table.name in APP_TABLE_NAMES


def _database_url() -> str:
    """Prefer the explicit Alembic URL (CI/tests); fall back to Settings."""
    return config.get_main_option("sqlalchemy.url") or get_settings().sqlalchemy_database_url


def run_migrations_offline() -> None:
    context.configure(
        url=_database_url(),
        target_metadata=target_metadata,
        include_object=include_object,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    # A short-lived NullPool engine: migrations are an explicit deployment/CI
    # step, not a per-request pool (brief §2.2).
    engine = create_engine(_database_url(), poolclass=pool.NullPool)
    with engine.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            include_object=include_object,
            compare_type=True,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
