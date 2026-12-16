"""Exercise the runtime role against a provisioned disposable PostgreSQL."""

import os
import uuid

import pytest
from httpx2 import ASGITransport, AsyncClient
from sqlalchemy import text

import src.config
from src.auth import access, api, dependencies
from src.config import Settings
from src.jobs import dependencies as jobs_dependencies
from src.jobs.worker import Worker
from src.main import app

pytestmark = pytest.mark.real_security


async def test_runtime_role_processes_and_protects_documents(monkeypatch, tmp_path):
    database_url = os.environ.get("TEST_RUNTIME_DATABASE_URL")
    if not database_url:
        pytest.skip("TEST_RUNTIME_DATABASE_URL requires a provisioned disposable database")
    settings = Settings(
        _env_file=None,
        DATABASE_URL=database_url,
        JOBS_DIR=str(tmp_path),
        AUTH_ACCESS_MODE="temporary",
        AUTH_BRIDGE_SECRET=uuid.uuid4().hex,
        CACHE_ENABLED=False,
    )
    for module in (src.config, access, api, dependencies, jobs_dependencies):
        monkeypatch.setattr(module, "get_settings", lambda: settings)

    auth = dependencies.auth_repository
    jobs = jobs_dependencies.job_repository
    store = jobs_dependencies.artifact_store
    cache = jobs_dependencies.result_cache
    factories = (auth, jobs, store, cache, jobs_dependencies.cache_artifacts)
    for factory in factories:
        factory.cache_clear()

    repository = jobs()
    worker = Worker(settings, repository, store())
    bridge = {"X-DocMasker-Auth-Bridge": settings.auth_bridge_secret}
    session_ids = []
    job_id = None
    try:
        with repository.engine.connect() as connection:
            capabilities = connection.execute(
                text("""
                SELECT current_user = 'docmasker_runtime',
                       NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls),
                       NOT has_database_privilege(current_user, current_database(), 'CREATE,TEMP'),
                       NOT has_schema_privilege(current_user, 'public', 'CREATE'),
                       NOT has_table_privilege(current_user, 'public.alembic_version', 'SELECT,UPDATE'),
                       NOT has_table_privilege(current_user, 'public.jobs', 'TRUNCATE')
                FROM pg_roles WHERE rolname = current_user
            """)
            ).one()
            assert all(capabilities)

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            assert (await client.get("/ready")).status_code == 200
            for _ in range(2):
                session = await client.post(
                    "/api/auth/sessions",
                    headers=bridge,
                    json={"provider": "temporary", "subject": uuid.uuid4().hex},
                )
                assert session.status_code == 200
                session_ids.append(session.json()["session_id"])
            owner = {**bridge, "X-DocMasker-Session": session_ids[0]}
            other = {**bridge, "X-DocMasker-Session": session_ids[1]}
            response = await client.post(
                "/api/jobs", headers=owner, data={"kind": "mask_text", "text": "Почта test@example.invalid"}
            )
            assert response.status_code == 202
            submitted = response.json()
            job_id = submitted["job_id"]
            claimed = repository.claim_with_owner(lease_seconds=30, concurrency=1)
            assert claimed is not None
            job, claim = claimed
            assert job.id == job_id
            worker.run_one(job.id, claim)
            result = await client.get(submitted["result_url"], headers=owner)
            assert result.status_code == 200
            assert "no-store" in result.headers["cache-control"]
            assert (await client.get(submitted["result_url"], headers=other)).status_code == 404
    finally:
        with repository.engine.begin() as connection:
            if job_id is not None:
                connection.execute(text("DELETE FROM jobs WHERE id = :id"), {"id": job_id})
            for session_id in session_ids:
                connection.execute(text("DELETE FROM auth_sessions WHERE id = :id"), {"id": session_id})
        repository.dispose()
        auth().dispose()
        for factory in factories:
            factory.cache_clear()
