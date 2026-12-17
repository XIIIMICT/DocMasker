"""Authentication boundary tests use synthetic identities and headers only."""

from collections.abc import Callable
from datetime import UTC, datetime
from hashlib import sha256
from hmac import new
from urllib.parse import quote

import pytest
from fastapi import APIRouter, Depends, FastAPI
from httpx2 import ASGITransport, AsyncClient

from src.auth.identity import CLAIM_HEADERS, InvalidIdentityError, require_authenticated_user, verify_signed_identity
from src.auth.schema import users
from src.config import get_settings
from src.errors import install_error_handlers


def signed_headers(*, timestamp: str | None = None) -> dict[str, str]:
    values = [
        "test-user@docmasker.example",
        "Test User",
        "synthetic-subject",
        "http://keycloak.test/realms/docmasker",
        "test-user",
        "Test",
        "User",
        "true",
    ]
    issued_at = timestamp or str(int(datetime.now(UTC).timestamp()))
    payload = "\n".join([issued_at, *values]).encode("utf-8")
    signature = new(get_settings().auth_secret.encode("utf-8"), payload, sha256).hexdigest()
    return {
        **{header: quote(value, safe="") for header, value in zip(CLAIM_HEADERS, values, strict=True)},
        "X-DocMasker-Identity-Timestamp": issued_at,
        "X-DocMasker-Identity-Signature": signature,
    }


def protected_app() -> FastAPI:
    app = FastAPI()
    router = APIRouter(prefix="/api", dependencies=[Depends(require_authenticated_user)])

    @router.get("/private")
    async def private_read() -> dict[str, str]:
        return {"status": "ok"}

    @router.post("/private")
    async def private_write() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(router)
    install_error_handlers(app)
    return app


def test_signed_identity_is_decoded_after_signature_verification() -> None:
    identity = verify_signed_identity(signed_headers())

    assert identity.email == "test-user@docmasker.example"
    assert identity.sub == "synthetic-subject"
    assert identity.email_verified is True


def test_modified_and_stale_identity_headers_are_rejected() -> None:
    altered = signed_headers()
    altered["X-DocMasker-User-Email"] = "other@example.test"
    stale = signed_headers(timestamp="1")

    for headers in (altered, stale):
        try:
            verify_signed_identity(headers)
        except InvalidIdentityError:
            pass
        else:
            pytest.fail("invalid identity headers must fail closed")


def test_user_schema_has_email_key_oidc_identity_and_reserved_roles() -> None:
    assert users.c.email.primary_key is True
    assert users.c.oidc_sub.unique is True
    assert users.c.theme.server_default is not None
    assert users.c.role.server_default is not None
    assert {constraint.name for constraint in users.constraints} >= {
        "ck_users_email_lowercase",
        "ck_users_role",
        "ck_users_theme",
    }


async def test_backend_rejects_missing_identity_and_wrong_write_origin() -> None:
    app = protected_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        missing = await client.get("/api/private")
        wrong_origin = await client.post("/api/private", headers={**signed_headers(), "Origin": "http://other.test"})
        accepted = await client.post(
            "/api/private",
            headers={**signed_headers(), "Origin": get_settings().auth_app_origin},
        )

    assert missing.status_code == 401
    assert missing.json()["code"] == "unauthorized"
    assert missing.json()["detail"] == "Войдите в систему, чтобы продолжить."
    assert missing.headers["X-Request-ID"] == missing.json()["request_id"]
    assert wrong_origin.status_code == 403
    assert wrong_origin.json()["code"] == "origin_forbidden"
    assert accepted.status_code == 200


async def test_login_session_registration_upserts_the_current_identity(monkeypatch: pytest.MonkeyPatch) -> None:
    from src.auth import api as auth_api
    from src.main import app

    captured: list[object] = []

    class Repository:
        def upsert(self, identity: object, *, theme: str | None = None) -> str:
            captured.append(identity)
            return theme or "system"

    async def run_blocking(callback: Callable[[], object]) -> object:
        return callback()

    monkeypatch.setattr(auth_api, "user_repository", Repository)
    monkeypatch.setattr(auth_api, "run_blocking", run_blocking)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/api/auth/session", headers={"Origin": get_settings().auth_app_origin})

    assert response.status_code == 200
    assert response.json() == {"theme": "system"}
    assert len(captured) == 1
    assert getattr(captured[0], "sub", None) == "test-subject"


async def test_profile_update_persists_theme_for_the_authenticated_identity(monkeypatch: pytest.MonkeyPatch) -> None:
    from src.auth import api as auth_api
    from src.main import app

    captured: list[tuple[object, str | None]] = []

    class Repository:
        def upsert(self, identity: object, *, theme: str | None = None) -> str:
            captured.append((identity, theme))
            return theme or "system"

    async def run_blocking(callback: Callable[[], object]) -> object:
        return callback()

    monkeypatch.setattr(auth_api, "user_repository", Repository)
    monkeypatch.setattr(auth_api, "run_blocking", run_blocking)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.patch(
            "/api/auth/profile",
            json={"theme": "dark"},
            headers={**signed_headers(), "Origin": get_settings().auth_app_origin},
        )

    assert response.status_code == 200
    assert response.json() == {"theme": "dark"}
    assert len(captured) == 1
    assert getattr(captured[0][0], "sub", None) == "test-subject"
    assert captured[0][1] == "dark"


async def test_profile_update_rejects_unknown_theme_without_echoing_input() -> None:
    from src.main import app

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.patch(
            "/api/auth/profile",
            json={"theme": "private-value"},
            headers={**signed_headers(), "Origin": get_settings().auth_app_origin},
        )

    assert response.status_code == 422
    assert response.json()["code"] == "validation_error"
    assert "private-value" not in response.text
