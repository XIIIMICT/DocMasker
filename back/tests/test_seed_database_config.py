"""The seeder must hand Alembic the exact URL, including encoded options."""

from io import StringIO

import pytest

from src.scripts.check_schema_contract import main as check_schema_main
from src.scripts.schema_contract import report_schema_contract
from src.scripts.seed_database import _alembic_config, _with_connect_timeout


def test_encoded_search_path_url_round_trips_through_alembic_config() -> None:
    url = "postgresql+psycopg://dm:redacted@db:5432/dm?options=-csearch_path%3Dscratch"
    cfg = _alembic_config(url)
    assert cfg.get_main_option("sqlalchemy.url") == url
    script_location = cfg.get_main_option("script_location")
    assert script_location is not None
    assert script_location.endswith("migrations")


def test_schema_contract_report_is_safe_and_fails_closed() -> None:
    output = StringIO()
    assert report_schema_contract([], output) is True
    assert "Schema contract passed." in output.getvalue()

    output = StringIO()
    assert report_schema_contract(["column:jobs.owner_sub"], output) is False
    assert "column:jobs.owner_sub: MISSING" in output.getvalue()
    assert "Schema contract failed." in output.getvalue()


def test_schema_check_requires_database_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    assert check_schema_main() == 2


def test_seed_connection_timeout_preserves_explicit_options() -> None:
    from sqlalchemy.engine import make_url

    base = "postgresql+psycopg://user:password@localhost:5432/testdb?application_name=seed"
    value = make_url(_with_connect_timeout(base, 5))
    assert value.query["connect_timeout"] == "5"
    assert value.query["application_name"] == "seed"
    configured = make_url(_with_connect_timeout(base + "&connect_timeout=9", 5))
    assert configured.query["connect_timeout"] == "9"
