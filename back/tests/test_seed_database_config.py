"""The seeder must hand Alembic the exact URL, including encoded options."""

from io import StringIO
from typing import Self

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


def test_schema_check_requires_an_explicit_connection(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("DATABASE_URL", "POSTGRES_HOST", "POSTGRES_PORT", "POSTGRES_DB", "POSTGRES_USER", "POSTGRES_PASSWORD"):
        monkeypatch.delenv(name, raising=False)
    assert check_schema_main() == 2


def test_schema_check_rejects_malformed_url_without_disclosure(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    credential = "synthetic-private-value"
    monkeypatch.setenv("DATABASE_URL", f"postgresql+psycopg://user:{credential}@host:invalid/db")
    assert check_schema_main() == 2
    output = capsys.readouterr()
    assert credential not in output.out + output.err


@pytest.mark.parametrize("port", ["invalid", "0", "65536"])
def test_schema_check_rejects_an_invalid_component_port(monkeypatch: pytest.MonkeyPatch, port: str) -> None:
    for name, value in {
        "DATABASE_URL": "",
        "POSTGRES_HOST": "synthetic-postgres",
        "POSTGRES_PORT": port,
        "POSTGRES_DB": "synthetic",
        "POSTGRES_USER": "synthetic-runtime",
        "POSTGRES_PASSWORD": "synthetic-value",
    }.items():
        monkeypatch.setenv(name, value)
    assert check_schema_main() == 2


def test_schema_check_accepts_explicit_components_without_printing_credentials(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from sqlalchemy.engine import URL, make_url

    import src.scripts.check_schema_contract as script

    credential = "synthetic-value" + "@:/"
    for name, value in {
        "DATABASE_URL": "",
        "POSTGRES_HOST": "synthetic-postgres",
        "POSTGRES_PORT": "5432",
        "POSTGRES_DB": "synthetic",
        "POSTGRES_USER": "synthetic-runtime",
        "POSTGRES_PASSWORD": credential,
    }.items():
        monkeypatch.setenv(name, value)
    observed: list[URL] = []

    class Engine:
        def connect(self) -> Self:
            return self

        def __enter__(self) -> Self:
            return self

        def __exit__(self, *_args: object) -> None:
            pass

        def dispose(self) -> None:
            pass

    def create_engine(url: str | URL) -> Engine:
        observed.append(make_url(url))
        return Engine()

    monkeypatch.setattr(script, "create_engine", create_engine)
    monkeypatch.setattr(script, "missing_schema_contract", lambda _connection: [])
    assert check_schema_main() == 0
    assert observed[0].host == "synthetic-postgres"
    assert observed[0].password == credential
    output = capsys.readouterr()
    assert credential not in output.out + output.err


def test_seed_connection_timeout_preserves_explicit_options() -> None:
    from sqlalchemy.engine import make_url

    base = "postgresql+psycopg://user:password@localhost:5432/testdb?application_name=seed"
    value = make_url(_with_connect_timeout(base, 5))
    assert value.query["connect_timeout"] == "5"
    assert value.query["application_name"] == "seed"
    configured = make_url(_with_connect_timeout(base + "&connect_timeout=9", 5))
    assert configured.query["connect_timeout"] == "9"
