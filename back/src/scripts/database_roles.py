"""Provision narrowly scoped application and migration roles on the selected database."""

import re

from psycopg import sql
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection, make_url

from src.config import Settings, get_settings

_APP_TABLES = ("users", "jobs", "office_reviews", "office_batches", "pdf_drafts")
_ALL_TABLES = (*_APP_TABLES, "alembic_version")
_ROLE = re.compile(r"[a-z][a-z0-9_]{0,62}\Z")


def _names(settings: Settings) -> tuple[str, str]:
    runtime, migrator = settings.postgres_runtime_user, settings.postgres_migrator_user
    if not _ROLE.fullmatch(runtime) or not _ROLE.fullmatch(migrator) or runtime == migrator:
        msg = "Invalid application role configuration."
        raise ValueError(msg)
    return runtime, migrator


def _execute(connection: Connection, statement: sql.Composable) -> None:
    connection.exec_driver_sql(statement.as_string(connection.connection.driver_connection))


def _ensure_role(connection: Connection, name: str, password: str) -> None:
    if len(password) < 16:
        msg = "A separate application role password is required."
        raise ValueError(msg)
    row = (
        connection.execute(
            text("""
        SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
               EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid) AS has_membership,
               EXISTS (SELECT 1 FROM pg_database WHERE datname = current_database() AND datdba = pg_roles.oid) AS owns_database
        FROM pg_roles WHERE rolname = :name
    """),
            {"name": name},
        )
        .mappings()
        .first()
    )
    if row and any(row.values()):
        msg = "An existing application role has unexpected privileges."
        raise ValueError(msg)
    if row:
        statement = sql.SQL("ALTER ROLE {} WITH LOGIN NOINHERIT PASSWORD {}").format(
            sql.Identifier(name), sql.Literal(password)
        )
    else:
        statement = sql.SQL(
            "CREATE ROLE {} WITH LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD {}"
        ).format(sql.Identifier(name), sql.Literal(password))
    _execute(connection, statement)


def _grant_tables(connection: Connection, runtime: str) -> None:
    schema = connection.execute(text("SELECT current_schema()")).scalar_one()
    if not schema or schema in {"pg_catalog", "information_schema"}:
        msg = "Invalid application schema."
        raise ValueError(msg)
    existing = set(
        connection.execute(
            text("SELECT tablename FROM pg_tables WHERE schemaname = :schema AND tablename = ANY(:names)"),
            {"schema": schema, "names": list(_ALL_TABLES)},
        ).scalars()
    )
    for table in _APP_TABLES:
        if table in existing:
            _execute(
                connection,
                sql.SQL("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE {}.{} TO {}").format(
                    sql.Identifier(schema), sql.Identifier(table), sql.Identifier(runtime)
                ),
            )
    if "alembic_version" in existing:
        _execute(
            connection,
            sql.SQL("GRANT SELECT ON TABLE {}.alembic_version TO {}").format(
                sql.Identifier(schema), sql.Identifier(runtime)
            ),
        )


def provision(settings: Settings) -> None:
    runtime, migrator = _names(settings)
    engine = create_engine(settings.sqlalchemy_database_url)
    try:
        with engine.begin() as connection:
            _ensure_role(connection, runtime, settings.postgres_runtime_password)
            _ensure_role(connection, migrator, settings.postgres_migrator_password)
            database = connection.execute(text("SELECT current_database()")).scalar_one()
            schema = connection.execute(text("SELECT current_schema()")).scalar_one()
            if not schema or schema in {"pg_catalog", "information_schema"}:
                msg = "Invalid application schema."
                raise ValueError(msg)
            for name in (runtime, migrator):
                _execute(
                    connection,
                    sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(
                        sql.Identifier(database), sql.Identifier(name)
                    ),
                )
                _execute(
                    connection,
                    sql.SQL("GRANT USAGE ON SCHEMA {} TO {}").format(sql.Identifier(schema), sql.Identifier(name)),
                )
            _execute(
                connection,
                sql.SQL("GRANT CREATE ON SCHEMA {} TO {}").format(sql.Identifier(schema), sql.Identifier(migrator)),
            )
            if connection.execute(
                text("SELECT has_schema_privilege(:name, :schema, 'CREATE')"), {"name": runtime, "schema": schema}
            ).scalar_one():
                msg = "Runtime role inherits CREATE on the application schema; adjust shared grants explicitly."
                raise ValueError(msg)
            existing = set(
                connection.execute(
                    text("SELECT tablename FROM pg_tables WHERE schemaname = :schema AND tablename = ANY(:names)"),
                    {"schema": schema, "names": list(_ALL_TABLES)},
                ).scalars()
            )
            for table in _ALL_TABLES:
                if table in existing:
                    _execute(
                        connection,
                        sql.SQL("ALTER TABLE {}.{} OWNER TO {}").format(
                            sql.Identifier(schema), sql.Identifier(table), sql.Identifier(migrator)
                        ),
                    )
            _grant_tables(connection, runtime)
    finally:
        engine.dispose()


def migrator_url(settings: Settings) -> str:
    _, migrator = _names(settings)
    if settings.migrator_database_url:
        url = make_url(settings.migrator_database_url)
        if url.username != migrator:
            msg = "Migrator URL must use the configured migration role."
            raise ValueError(msg)
        return url.render_as_string(hide_password=False)
    if len(settings.postgres_migrator_password) < 16:
        msg = "A separate migration role password is required."
        raise ValueError(msg)
    return (
        make_url(settings.sqlalchemy_database_url)
        .set(username=migrator, password=settings.postgres_migrator_password)
        .render_as_string(hide_password=False)
    )


def grant_after_migration(settings: Settings, url: str) -> None:
    runtime, migrator = _names(settings)
    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            if connection.execute(text("SELECT current_user")).scalar_one() != migrator:
                msg = "Migration did not use the configured migration role."
                raise ValueError(msg)
            _grant_tables(connection, runtime)
    finally:
        engine.dispose()


def main() -> None:
    try:
        provision(get_settings())
    except Exception:  # noqa: BLE001 - credentials and server diagnostics must stay private
        msg = "Could not provision isolated database roles. Check the target and grants."
        raise SystemExit(msg) from None
    print("DocMasker database roles provisioned.")  # noqa: T201


if __name__ == "__main__":
    main()
