"""Persist the current Keycloak profile without storing tokens or claims in logs."""

from functools import lru_cache
from typing import TYPE_CHECKING

from sqlalchemy import create_engine, func, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.engine import Engine

from src.config import Settings, get_settings

from .schema import ThemePreference, users

if TYPE_CHECKING:
    from .identity import UserIdentity


class UserRepository:
    def __init__(self, settings: Settings) -> None:
        self._engine: Engine = create_engine(
            settings.sqlalchemy_database_url,
            pool_size=2,
            max_overflow=2,
            pool_pre_ping=True,
            connect_args={"connect_timeout": int(settings.db_connect_timeout_seconds)},
        )

    def upsert(self, identity: UserIdentity) -> ThemePreference:
        values = {
            "email": identity.email,
            "oidc_sub": identity.sub,
            "preferred_username": identity.preferred_username,
            "name": identity.name,
            "email_verified": identity.email_verified,
        }
        statement = insert(users).values(**values)
        updates = {
            "email": statement.excluded.email,
            "preferred_username": statement.excluded.preferred_username,
            "name": statement.excluded.name,
            "email_verified": statement.excluded.email_verified,
            "updated_at": func.now(),
        }
        statement = statement.on_conflict_do_update(
            index_elements=[users.c.oidc_sub],
            set_=updates,
        ).returning(users.c.theme)
        with self._engine.begin() as connection:
            return _theme_preference(connection.execute(statement).scalar_one())

    def update_theme(self, sub: str, theme: ThemePreference) -> ThemePreference | None:
        # A session from another tab may predate the most recent Keycloak login.
        statement = (
            update(users)
            .where(users.c.oidc_sub == sub)
            .values(theme=theme, updated_at=func.now())
            .returning(users.c.theme)
        )
        with self._engine.begin() as connection:
            saved = connection.execute(statement).scalar_one_or_none()
        return _theme_preference(saved) if saved is not None else None

    def dispose(self) -> None:
        self._engine.dispose()


@lru_cache(maxsize=1)
def user_repository() -> UserRepository:
    return UserRepository(get_settings())


def _theme_preference(value: object) -> ThemePreference:
    if value == "system":
        return "system"
    if value == "light":
        return "light"
    if value == "dark":
        return "dark"
    message = "Stored user theme violates the schema constraint."
    raise RuntimeError(message)
