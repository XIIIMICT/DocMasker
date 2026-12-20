"""Exercise restricted application roles only in a disposable PostgreSQL schema."""

import secrets
import uuid

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError

from src.config import Settings
from src.scripts.database_roles import grant_after_migration, migrator_url, provision


def test_runtime_and_migrator_are_separate_and_limited(pg_url: str) -> None:
    token = uuid.uuid4().hex[:12]
    schema, runtime, migrator = (f"dm_{prefix}_{token}" for prefix in ("schema", "runtime", "migrator"))
    password = secrets.token_urlsafe(24)
    owner_url = make_url(pg_url).update_query_dict({"options": f"-csearch_path={schema}"})
    owner = create_engine(pg_url)
    scoped = create_engine(owner_url)
    try:
        with owner.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
        with scoped.begin() as connection:
            connection.exec_driver_sql("CREATE TABLE users (id integer primary key)")
            connection.exec_driver_sql("CREATE TABLE alembic_version (version_num varchar(32))")
        settings = Settings.model_validate(
            {
                "database_url": owner_url.render_as_string(hide_password=False),
                "postgres_runtime_user": runtime,
                "postgres_runtime_password": password,
                "postgres_migrator_user": migrator,
                "postgres_migrator_password": password,
            }
        )
        provision(settings)
        provision(settings)
        migration_url = migrator_url(settings)
        grant_after_migration(settings, migration_url)
        app = create_engine(owner_url.set(username=runtime, password=password))
        try:
            with app.begin() as connection:
                connection.execute(text("INSERT INTO users VALUES (1)"))
                assert connection.execute(text("SELECT id FROM users")).scalar_one() == 1
            with app.begin() as connection, pytest.raises(DBAPIError):
                connection.execute(text("CREATE TABLE forbidden (id integer)"))
        finally:
            app.dispose()
        migration = create_engine(migration_url)
        try:
            with migration.begin() as connection:
                connection.execute(text("CREATE TABLE migration_probe (id integer)"))
        finally:
            migration.dispose()
    finally:
        scoped.dispose()
        with owner.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE')
            for name in (runtime, migrator):
                exists = connection.execute(text("SELECT 1 FROM pg_roles WHERE rolname=:name"), {"name": name}).scalar()
                if exists:
                    connection.exec_driver_sql(f'DROP OWNED BY "{name}"')
                    connection.exec_driver_sql(f'DROP ROLE "{name}"')
        owner.dispose()
