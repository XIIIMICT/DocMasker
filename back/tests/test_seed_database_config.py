"""The seeder must hand Alembic the exact URL, including encoded options."""

from src.scripts.seed_database import _alembic_config


def test_encoded_search_path_url_round_trips_through_alembic_config() -> None:
    url = "postgresql+psycopg://dm:redacted@db:5432/dm?options=-csearch_path%3Dscratch"
    cfg = _alembic_config(url)
    assert cfg.get_main_option("sqlalchemy.url") == url
    script_location = cfg.get_main_option("script_location")
    assert script_location is not None
    assert script_location.endswith("migrations")
