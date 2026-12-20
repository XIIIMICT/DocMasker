"""Real server-side two-principal regressions. All contents are synthetic canaries."""

import io
import logging
import uuid
import zipfile
from pathlib import Path

import pytest
from httpx2 import ASGITransport, AsyncClient
from sqlalchemy import create_engine, text

from src.auth import access, dependencies
from src.auth import api as auth_api
from src.auth.context import Principal, principal
from src.config import Settings
from src.jobs import dependencies as jobs_dependencies
from src.jobs.repository import JobRepository
from src.jobs.storage import ArtifactStore
from src.main import app
from src.masking.executor import run_blocking, run_cpu
from src.masking.review_sessions import review_session_store

pytestmark = pytest.mark.real_security
BRIDGE = "synthetic-test-auth-bridge-only-never-a-deployment-secret"
CANARY = "SYNTHETIC_PROTECTED_CANARY_not_for_logs"


@pytest.fixture
def security_env(pg_url, clean_jobs, tmp_path, monkeypatch):
    settings = Settings(
        _env_file=None,
        DATABASE_URL=pg_url,
        JOBS_DIR=str(tmp_path),
        AUTH_BRIDGE_SECRET=BRIDGE,
        AUTH_ACCESS_MODE="temporary",
        CACHE_ENABLED=False,
    )
    for module in [access, dependencies, jobs_dependencies, auth_api]:
        monkeypatch.setattr(module, "get_settings", lambda: settings)
    import src.config
    import src.masking.review_sessions
    import src.uploads

    monkeypatch.setattr(src.config, "get_settings", lambda: settings)
    monkeypatch.setattr(src.masking.review_sessions, "get_settings", lambda: settings)
    monkeypatch.setattr(src.uploads, "get_settings", lambda: settings)
    dependencies.auth_repository.cache_clear()
    jobs_dependencies.job_repository.cache_clear()
    jobs_dependencies.artifact_store.cache_clear()
    review_session_store.cache_clear()
    engine = create_engine(pg_url)
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM auth_sessions"))
        connection.execute(text("DELETE FROM auth_accounts"))
    yield settings
    jobs_dependencies.job_repository().dispose()
    dependencies.auth_repository().dispose()
    dependencies.auth_repository.cache_clear()
    jobs_dependencies.job_repository.cache_clear()
    jobs_dependencies.artifact_store.cache_clear()
    review_session_store.cache_clear()
    engine.dispose()


async def session(client, subject):
    response = await client.post(
        "/api/auth/sessions",
        json={"provider": "temporary", "subject": subject},
        headers={"X-DocMasker-Auth-Bridge": BRIDGE},
    )
    assert response.status_code == 200
    return {"X-DocMasker-Auth-Bridge": BRIDGE, "X-DocMasker-Session": response.json()["session_id"]}


def archive(entries):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as output:
        for name, value in entries.items():
            output.writestr(name, value)
    return buffer.getvalue()


async def test_two_users_result_keys_status_cancel_and_logout(security_env, caplog):
    caplog.set_level(logging.INFO, logger="docmasker.audit")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        a, b = await session(client, "synthetic-a"), await session(client, "synthetic-b")
        submitted = await client.post("/api/jobs", data={"kind": "mask_text", "text": CANARY}, headers=a)
        assert submitted.status_code == 202
        job = submitted.json()
        repo = JobRepository(security_env)
        repo.claim(lease_seconds=30, concurrency=1)
        ArtifactStore(security_env.jobs_dir).write(
            job["job_id"], "result", archive({"keys.yaml": CANARY, "masked.txt": "[MASK_1]"})
        )
        repo.succeed(job["job_id"], "result", ttl_seconds=3600)
        own = await client.get(job["result_url"], headers=a)
        assert own.status_code == 200
        assert "no-store" in own.headers["cache-control"]
        assert (await client.get(job["status_url"], headers=b)).status_code == 404
        assert (await client.get(job["result_url"], headers=b)).status_code == 404
        assert (await client.delete(job["status_url"], headers=b)).status_code == 404
        assert (await client.get(job["result_url"])).status_code == 401
        assert (
            await client.get(job["result_url"], headers={"X-DocMasker-Session": a["X-DocMasker-Session"]})
        ).status_code == 401
        assert (
            await client.post(
                "/api/auth/sessions/revoke",
                json={"session_id": a["X-DocMasker-Session"]},
                headers={"X-DocMasker-Auth-Bridge": BRIDGE},
            )
        ).status_code == 200
        assert (await client.get(job["result_url"], headers=a)).status_code == 401
        assert (await client.get(f"/api/jobs/{CANARY}", headers=b)).status_code == 404
        assert "document_access" in caplog.text
        assert CANARY not in caplog.text
        repo.dispose()


async def test_owner_scoped_dedupe_and_expired_session(security_env):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        a, b = await session(client, "synthetic-a"), await session(client, "synthetic-b")

        async def submit(headers) -> str:
            response = await client.post("/api/jobs", data={"kind": "mask_text", "text": CANARY}, headers=headers)
            assert response.status_code == 202
            return response.json()["job_id"]

        first = await submit(a)
        assert await submit(a) == first
        assert await submit(b) != first
        engine = create_engine(security_env.sqlalchemy_database_url)
        with engine.begin() as connection:
            connection.execute(
                text("UPDATE auth_sessions SET expires_at = clock_timestamp() - interval '1 second' WHERE id=:id"),
                {"id": uuid.UUID(a["X-DocMasker-Session"])},
            )
        assert (await client.get(f"/api/jobs/{first}", headers=a)).status_code == 401
        engine.dispose()


async def test_review_originals_are_owner_scoped_for_both_office_formats(security_env):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        a, b = await session(client, "synthetic-a"), await session(client, "synthetic-b")
        for extension, endpoint in [("docx", "/api/review-file"), ("xlsx", "/api/review-xlsx")]:
            source = (Path(__file__).parents[2] / "front/e2e/fixtures" / f"review-attributes.{extension}").read_bytes()
            response = await client.post(
                "/api/review-session", files={"file": (f"synthetic.{extension}", source)}, headers=a
            )
            assert response.status_code == 200
            data = {"session_id": response.json()["session_id"], "selected_types": '["person"]'}
            assert (await client.post(endpoint, data=data, headers=b)).status_code == 404
            assert (await client.post(endpoint, data=data, headers=a)).status_code == 200


async def test_document_authority_survives_both_thread_pools():
    actor = Principal("a" * 64, str(uuid.uuid4()), "operator")
    token = principal.set(actor)
    try:
        assert await run_cpu(principal.get) == actor
        assert await run_blocking(principal.get) == actor
    finally:
        principal.reset(token)


async def test_session_creation_requires_bridge_and_is_rate_limited(security_env):
    object.__setattr__(security_env, "auth_session_create_per_minute", 1)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        body = {"provider": "temporary", "subject": "synthetic-a"}
        assert (await client.post("/api/auth/sessions", json=body)).status_code == 401
        await session(client, "synthetic-a")
        response = await client.post("/api/auth/sessions", json=body, headers={"X-DocMasker-Auth-Bridge": BRIDGE})
        assert response.status_code == 429


@pytest.mark.parametrize(
    ("kind", "prefix", "export_suffix"),
    [("review_pdf", "/api/pdf-review", "/export"), ("review_pdf_docx", "/api/pdf-to-docx", "/docx")],
)
async def test_pdf_metadata_images_exports_are_owner_scoped(security_env, kind, prefix, export_suffix):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        a, b = await session(client, "synthetic-a"), await session(client, "synthetic-b")
        actor = dependencies.auth_repository().session_principal(a["X-DocMasker-Session"])
        repo = JobRepository(security_env)
        token = principal.set(actor)
        try:
            job = repo.create(kind, max_active=16, ttl_seconds=3600)
        finally:
            principal.reset(token)
        repo.claim(lease_seconds=30, concurrency=1)
        ArtifactStore(security_env.jobs_dir).write(
            job.id, "result", archive({"review.json": "{}", "page-0001.png": b"synthetic-image"})
        )
        repo.succeed(job.id, "result", ttl_seconds=3600)
        assert (await client.get(f"{prefix}/{job.id}", headers=a)).status_code == 200
        assert (await client.get(f"{prefix}/{job.id}/pages/1", headers=a)).status_code == 200
        assert (await client.get(f"{prefix}/{job.id}", headers=b)).status_code == 404
        assert (await client.get(f"{prefix}/{job.id}/pages/1", headers=b)).status_code == 404
        url = "/api/apply-pdf-review" if kind == "review_pdf" else f"{prefix}/{job.id}{export_suffix}"
        assert (await client.post(url, json={"job_id": job.id}, headers=b)).status_code == 404
        if kind == "review_pdf":
            assert (
                await client.post(url, json={"job_id": job.id, "output_mode": "reversible"}, headers=b)
            ).status_code == 404
        repo.dispose()


@pytest.mark.parametrize("kind", ["apply_pdf", "restore_pdf"])
async def test_pdf_recovery_downloads_status_cancel_revoked_expired(security_env, kind):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        a, b = await session(client, "synthetic-a"), await session(client, "synthetic-b")
        actor = dependencies.auth_repository().session_principal(a["X-DocMasker-Session"])
        repo = JobRepository(security_env)
        token = principal.set(actor)
        try:
            job = repo.create(kind, max_active=16, ttl_seconds=3600)
        finally:
            principal.reset(token)
        repo.claim(lease_seconds=30, concurrency=1)
        store = ArtifactStore(security_env.jobs_dir)
        store.write(
            job.id, "result", archive({"masked.pdf": b"synthetic", "restored.pdf": b"synthetic", "keys.yaml": CANARY})
        )
        # A spool file alone does not publish keys or results.
        assert (await client.get(f"/api/pdf-results/{job.id}/pdf", headers=a)).status_code == 404
        repo.succeed(job.id, "result", ttl_seconds=3600)
        routes = [f"/api/jobs/{job.id}", f"/api/jobs/{job.id}/result", f"/api/pdf-results/{job.id}/pdf"]
        if kind == "apply_pdf":
            routes.append(f"/api/pdf-results/{job.id}/keys")
        for route in routes:
            own = await client.get(route, headers=a)
            assert own.status_code == 200
            if not route.endswith(job.id):
                assert own.headers["cache-control"] == "no-store"
            assert (await client.get(route, headers=b)).status_code == 404
            assert (await client.get(route)).status_code == 401
        assert (await client.delete(f"/api/jobs/{job.id}", headers=b)).status_code == 404
        engine = create_engine(security_env.sqlalchemy_database_url)
        with engine.begin() as connection:
            connection.execute(
                text("UPDATE jobs SET result_expires_at=clock_timestamp()-interval '1 second' WHERE id=:id"),
                {"id": uuid.UUID(job.id)},
            )
        assert store.path_for(job.id, "result").is_file()
        assert (await client.get(routes[0], headers=a)).json()["result_url"] is None
        for route in routes[1:]:
            assert (await client.get(route, headers=a)).status_code == 404
        with engine.begin() as connection:
            connection.execute(
                text("UPDATE auth_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=:id"),
                {"id": uuid.UUID(a["X-DocMasker-Session"])},
            )
        for route in routes:
            assert (await client.get(route, headers=a)).status_code == 401
        engine.dispose()
        repo.dispose()


async def test_roles_come_from_server_and_account_revocation_is_immediate(security_env):
    object.__setattr__(security_env, "auth_access_mode", "telegram")
    object.__setattr__(security_env, "telegram_admin_id", "99999001")
    repo = dependencies.auth_repository()
    ids = ["99999001", "99999002"]
    for identifier in ids:
        account = repo.access(identifier)
        repo.decide(account["request_id"], "approve")
    sessions = [repo.create_session("telegram", identifier) for identifier in ids]
    assert repo.session_principal(sessions[0]["session_id"]).role == "admin"
    assert repo.session_principal(sessions[1]["session_id"]).role == "operator"
    object.__setattr__(security_env, "telegram_admin_id", "99999003")
    assert repo.session_principal(sessions[0]["session_id"]).role == "operator"
    engine = create_engine(security_env.sqlalchemy_database_url)
    with engine.begin() as connection:
        connection.execute(text("UPDATE auth_accounts SET status='rejected' WHERE telegram_id=:id"), {"id": ids[1]})
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        header = {"X-DocMasker-Auth-Bridge": BRIDGE, "X-DocMasker-Session": sessions[1]["session_id"]}
        assert (await client.get("/api/session", headers=header)).status_code == 401
    engine.dispose()


async def test_direct_masking_shares_parallel_admission(security_env, monkeypatch):
    import asyncio
    import threading

    from src.masking import router

    settings = security_env.model_copy(update={"parallel_processing_enabled": True, "parallel_total_limit": 1})
    monkeypatch.setattr(router, "get_settings", lambda: settings)
    started, finish = threading.Event(), threading.Event()
    original = router.mask_document

    def controlled(request) -> tuple:
        if request.text == "first synthetic input":
            started.set()
            assert finish.wait(20)
        return original(request)

    monkeypatch.setattr(router, "mask_document", controlled)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        a, b = await session(client, "capacity-a"), await session(client, "capacity-b")
        first = asyncio.create_task(client.post("/api/mask", json={"text": "first synthetic input"}, headers=a))
        try:
            assert await asyncio.to_thread(started.wait, 10)
            other = await client.post("/api/mask", json={"text": "second synthetic input"}, headers=b)
            workbook = await client.post("/api/mask-file", files={"file": ("same.xlsx", b"synthetic")}, headers=b)
        finally:
            finish.set()
            assert (await first).status_code == 200
        assert other.status_code == 429
        assert other.json()["code"] == "processing_busy"
        assert workbook.status_code == 429
        assert workbook.json()["code"] == "processing_busy"
