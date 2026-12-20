"""Seed DocMasker's PostgreSQL substrate (mirrors ReportCollector's seed_database)."""

import argparse
import logging
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url

from src.config import get_settings
from src.scripts.schema_contract import missing_schema_contract, report_schema_contract

_REPO_ROOT = Path(__file__).resolve().parents[2]
LOGGER = logging.getLogger("docmasker.seed")


def _alembic_config(database_url: str) -> Config:
    cfg = Config(str(_REPO_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(_REPO_ROOT / "migrations"))
    # Alembic stores options in a ConfigParser: a URL with a percent-encoded
    # query value (e.g. search_path via %3D) would raise on set. Doubling the
    # percent signs round-trips through get_main_option() to the original URL.
    cfg.set_main_option("sqlalchemy.url", database_url.replace("%", "%%"))
    return cfg


def _with_connect_timeout(database_url: str, timeout: float) -> str:
    """Bound each connection attempt, including the Alembic engine."""
    url = make_url(database_url)
    if "connect_timeout" not in url.query:
        url = url.update_query_dict({"connect_timeout": str(max(1, int(timeout)))})
    return url.render_as_string(hide_password=False)


def main() -> None:
    """
    Apply Alembic migrations using the host-side POSTGRES_* settings.

    No ``--host`` override is needed: ``Settings.sqlalchemy_database_url``
    builds the URL from POSTGRES_HOST / POSTGRES_PORT in the root .env (host
    values), while compose overrides DATABASE_URL with POSTGRES_HOST_DOCKER
    for containers — the ReportCollector pattern.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reset", action="store_true", help="Drop the jobs table before migrating")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    settings = get_settings()
    url = _with_connect_timeout(settings.sqlalchemy_database_url, settings.db_connect_timeout_seconds)
    engine = create_engine(url, isolation_level="AUTOCOMMIT")
    with engine.connect() as connection:
        schema = inspect(connection).get_schema_names()
        if "public" not in schema:
            connection.execute(text("CREATE SCHEMA public"))
    engine.dispose()

    if args.reset:
        command.downgrade(_alembic_config(url), "base")
    command.upgrade(_alembic_config(url), "head")

    if make_url(url).username == settings.postgres_migrator_user:
        from src.scripts.database_roles import grant_after_migration  # noqa: PLC0415

        grant_after_migration(settings, url)

    engine = create_engine(url)
    with engine.connect() as connection:
        missing = missing_schema_contract(connection)
    engine.dispose()
    if not report_schema_contract(missing):
        msg = "Database schema is missing required DocMasker tables, columns or indexes."
        raise SystemExit(msg)
    LOGGER.info("PostgreSQL seeded: required schema contract present.")


if __name__ == "__main__":
    main()
