"""
PostgreSQL integration fixtures for the job-store tests (ADR-0003, Phase 1).

Tests must run against a real PostgreSQL: the `SKIP LOCKED` claim and lease
semantics are PostgreSQL-specific and cannot be validated on SQLite (brief
§2.1). Set TEST_DATABASE_URL (or DATABASE_URL) to an empty, disposable
database; the whole suite is skipped when no server is reachable, so a plain
offline `pytest` run stays deterministic and green. Migrations are applied once
per session; the `jobs` table is truncated between tests for isolation.
"""

import os
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

# CI runs as a non-root user where the container default /app/jobs is not
# writable. Tests must never depend on a container path: point JOBS_DIR at a
# writable temp directory BEFORE any module imports Settings/get_settings.
os.environ.setdefault("JOBS_DIR", str(Path(tempfile.gettempdir()) / "docmasker-test-jobs"))
os.environ.setdefault("AUTH_APP_ORIGIN", "http://127.0.0.1:5001")
os.environ.setdefault("AUTH_SECRET", "test-only-auth-secret-with-32-bytes-minimum")
os.environ.setdefault("AUTH_IDENTITY_TTL_SECONDS", "60")

from src.config import get_settings

get_settings.cache_clear()

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL") or os.environ.get("DATABASE_URL")


@pytest.fixture(autouse=True)
def legacy_api_tests_use_a_test_identity() -> Iterator[None]:
    """Keep existing route tests focused on their contract, not the new auth boundary."""
    from src.auth.identity import UserIdentity, require_authenticated_user
    from src.main import app

    previous = app.dependency_overrides.get(require_authenticated_user)

    async def test_identity() -> UserIdentity:
        return UserIdentity(
            email="test-user@docmasker.example",
            name="Test User",
            sub="test-subject",
            issuer="http://keycloak.test/realms/docmasker",
            preferred_username="test-user",
            given_name="Test",
            family_name="User",
            email_verified=True,
        )

    app.dependency_overrides[require_authenticated_user] = test_identity
    try:
        yield
    finally:
        if previous is None:
            app.dependency_overrides.pop(require_authenticated_user, None)
        else:
            app.dependency_overrides[require_authenticated_user] = previous


@pytest.fixture(scope="session")
def pg_url() -> str:
    if not TEST_DATABASE_URL:
        pytest.skip("TEST_DATABASE_URL is not set (PostgreSQL integration tests need a real server)")
    engine = create_engine(TEST_DATABASE_URL, connect_args={"connect_timeout": 2})
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except Exception as error:  # noqa: BLE001 (any driver/connection failure means skip)
        pytest.skip(f"PostgreSQL is not reachable: {type(error).__name__}")
    finally:
        engine.dispose()
    return TEST_DATABASE_URL


@pytest.fixture(autouse=False)
def migrated_database(pg_url: str) -> None:
    """Apply Alembic migrations once against the disposable test database."""
    from alembic import command
    from alembic.config import Config

    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", pg_url)
    command.upgrade(config, "head")


@pytest.fixture(autouse=False)
def clean_jobs(pg_url: str, migrated_database: None) -> Iterator[None]:
    """Isolate every test: clear rows + dispose caches before and after."""
    import gc

    from src.jobs import dependencies

    engine = create_engine(pg_url)
    try:
        with engine.begin() as connection:
            connection.execute(text("TRUNCATE TABLE pdf_drafts, office_batches, office_reviews, jobs"))
            connection.execute(
                text(
                    """INSERT INTO users (email, oidc_sub, preferred_username, name, email_verified, role)
                    VALUES ('test-user@docmasker.example', 'test-subject', 'test-user', 'Test User', true, 'user')
                    ON CONFLICT (email) DO UPDATE SET oidc_sub = EXCLUDED.oidc_sub,
                        preferred_username = EXCLUDED.preferred_username, name = EXCLUDED.name,
                        email_verified = EXCLUDED.email_verified"""
                )
            )
        _dispose_cached_repository()
        dependencies.job_repository.cache_clear()
        dependencies.artifact_store.cache_clear()
        gc.collect()
        yield
        _dispose_cached_repository()
        dependencies.job_repository.cache_clear()
        dependencies.artifact_store.cache_clear()
        gc.collect()
        with engine.begin() as connection:
            connection.execute(text("TRUNCATE TABLE pdf_drafts, office_batches, office_reviews, jobs"))
    finally:
        _dispose_cached_repository()
        engine.dispose()
        gc.collect()


def _dispose_cached_repository() -> None:
    """Close the process-wide pool before clearing the lru_cache."""
    from src.jobs import dependencies

    if dependencies.job_repository.cache_info().currsize:
        dependencies.job_repository().dispose()
