"""Check required DocMasker tables, columns and indexes without reading rows."""

import os
import sys

from sqlalchemy import create_engine
from sqlalchemy.engine import URL
from sqlalchemy.exc import SQLAlchemyError

from src.scripts.schema_contract import missing_schema_contract, report_schema_contract


def main() -> int:
    database_url: str | URL | None = os.environ.get("DATABASE_URL")
    if not database_url:
        names = ("POSTGRES_HOST", "POSTGRES_PORT", "POSTGRES_DB", "POSTGRES_USER", "POSTGRES_PASSWORD")
        values = {name: os.environ.get(name) for name in names}
        if not all(values.values()):
            sys.stderr.write("DATABASE_URL or explicit PostgreSQL connection settings are required.\n")
            return 2
        try:
            port = int(values["POSTGRES_PORT"] or "")
            if not 1 <= port <= 65535:
                raise ValueError  # noqa: TRY301
        except ValueError:
            sys.stderr.write("Invalid PostgreSQL connection settings.\n")
            return 2
        database_url = URL.create(
            "postgresql+psycopg",
            username=values["POSTGRES_USER"],
            password=values["POSTGRES_PASSWORD"],
            host=values["POSTGRES_HOST"],
            port=port,
            database=values["POSTGRES_DB"],
        )
    try:
        engine = create_engine(database_url)
    except SQLAlchemyError, ValueError, ImportError:
        sys.stderr.write("Invalid PostgreSQL connection settings.\n")
        return 2
    try:
        with engine.connect() as connection:
            missing = missing_schema_contract(connection)
    except SQLAlchemyError:
        sys.stderr.write("Database schema check is unavailable.\n")
        return 1
    finally:
        engine.dispose()
    return 0 if report_schema_contract(missing) else 1


if __name__ == "__main__":
    raise SystemExit(main())
