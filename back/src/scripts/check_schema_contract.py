"""Check required DocMasker tables, columns and indexes without reading rows."""

import os
import sys

from sqlalchemy import create_engine

from src.scripts.schema_contract import missing_schema_contract, report_schema_contract


def main() -> int:
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        sys.stderr.write("DATABASE_URL is required.\n")
        return 2
    engine = create_engine(database_url)
    try:
        with engine.connect() as connection:
            missing = missing_schema_contract(connection)
    finally:
        engine.dispose()
    return 0 if report_schema_contract(missing) else 1


if __name__ == "__main__":
    raise SystemExit(main())
