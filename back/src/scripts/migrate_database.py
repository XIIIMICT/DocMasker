"""Run migrations with the restricted migrator and refresh runtime grants."""

from alembic import command

from src.config import get_settings
from src.scripts.database_roles import grant_after_migration, migrator_url
from src.scripts.seed_database import _alembic_config, _with_connect_timeout


def main() -> None:
    try:
        settings = get_settings()
        url = _with_connect_timeout(migrator_url(settings), settings.db_connect_timeout_seconds)
        command.upgrade(_alembic_config(url), "head")
        grant_after_migration(settings, url)
    except Exception:  # noqa: BLE001 - do not disclose the database URL or driver messages
        msg = "Migration failed. Check the target and migrator grants."
        raise SystemExit(msg) from None


if __name__ == "__main__":
    main()
