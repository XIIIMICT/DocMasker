"""Shared auth repository dependency."""

from functools import lru_cache

from src.config import get_settings

from .repository import AuthRepository


@lru_cache(maxsize=1)
def auth_repository() -> AuthRepository:
    """Return the process-wide PostgreSQL authentication repository."""
    return AuthRepository(get_settings())
