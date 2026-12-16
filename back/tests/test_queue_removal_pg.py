"""Exercise mixed queue revocation against real PostgreSQL and artifacts."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from httpx2 import ASGITransport, AsyncClient
from sqlalchemy import insert

from src.auth.context import Principal, principal
from src.config import Settings
from src.jobs import dependencies, routing
from src.jobs.repository import IllegalTransitionError
from src.jobs.schema import office_batches
from src.main import app
from src.office import batches, service
from src.office import dependencies as office_dependencies
lazy from src.jobs.schemas import JobAccepted


async def test_mixed_clear_cancels_active_and_preserves_other_owner(pg_url, clean_jobs, tmp_path, monkeypatch):
    settings = Settings(
        _env_file=None,
        DATABASE_URL=pg_url,
        JOBS_DIR=str(tmp_path),
        OFFICE_CONFIRMATION=True,
        OFFICE_RUNNER_SOCKET=str(tmp_path / "office" / "runner.sock"),
        ORIGINAL_RECOVERY=True,
        OFFICE_BATCH=True,
    )
    for module in (dependencies, routing, office_dependencies, service, batches):
        monkeypatch.setattr(module, "get_settings", lambda: settings)
    office_dependencies.office_repository.cache_clear()
    office_dependencies.office_store.cache_clear()
    repository = dependencies.job_repository()
    store = dependencies.artifact_store()
    office = office_dependencies.office_repository()
    owned = []
    other = None
    session = principal.set(Principal("queue-owner-a", "queue-session-a", "operator"))
    try:
        for index in range(2):
            job = routing.enqueue(
                "review_pdf", input_bytes=f"synthetic-{index}".encode(), keys_bytes=b"{}", filename="synthetic.pdf"
            )
            owned.append(job.job_id)
        claimed = repository.claim_with_owner(lease_seconds=30, concurrency=1)
        assert claimed is not None
        active, claim = claimed
        office.create("queue-owner-a", "docx", "a" * 64)
        package = uuid4()
        with repository.engine.begin() as connection:
            connection.execute(
                insert(office_batches).values(
                    id=package,
                    owner_id="queue-owner-a",
                    created_at=datetime.now(UTC),
                    expires_at=datetime.now(UTC) + timedelta(hours=1),
                )
            )
        token = principal.set(Principal("queue-owner-b", "queue-session-b", "operator"))
        try:
            other = routing.enqueue(
                "review_pdf", input_bytes=b"other-synthetic", keys_bytes=b"{}", filename="other.pdf"
            ).job_id
        finally:
            principal.reset(token)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.delete("/api/office/queue")
        assert response.status_code == 200
        assert response.json() == {"deleted": 3, "pending": 1, "failed": 0}
        assert repository.get(active.id).status == "cancelling"
        with pytest.raises(IllegalTransitionError):
            repository.succeed(active.id, "result", claim=claim, ttl_seconds=30)
        assert all(repository.get(identifier).status in {"expired", "cancelling", "cancelled"} for identifier in owned)
        assert not office.recent("queue-owner-a", limit=None)
        token = principal.set(Principal("queue-owner-b", "queue-session-b", "operator"))
        try:
            assert repository.get(other).status == "queued"
            assert store.read(other, "input") == b"other-synthetic"
        finally:
            principal.reset(token)
    finally:
        principal.reset(session)
        office_dependencies.office_repository.cache_clear()
        office_dependencies.office_store.cache_clear()


def test_clear_waits_for_inflight_publication(pg_url, clean_jobs, tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from contextvars import copy_context
    from threading import Event

    from src.office import queue

    settings = Settings(
        _env_file=None,
        DATABASE_URL=pg_url,
        JOBS_DIR=str(tmp_path),
        OFFICE_CONFIRMATION=True,
        ORIGINAL_RECOVERY=True,
        OFFICE_RUNNER_SOCKET=str(tmp_path / "office" / "runner.sock"),
    )
    for module in (dependencies, routing, office_dependencies, service, batches):
        monkeypatch.setattr(module, "get_settings", lambda: settings)
    office_dependencies.office_repository.cache_clear()
    office_dependencies.office_store.cache_clear()
    store = dependencies.artifact_store()
    original_write = store.write
    copying, release, clearing = Event(), Event(), Event()

    def write(identifier, suffix, data) -> None:
        if suffix == "input":
            copying.set()
            assert release.wait(10)
        original_write(identifier, suffix, data)

    monkeypatch.setattr(store, "write", write)
    owner = f"queue-race-{uuid4()}"
    token = principal.set(Principal(owner, "queue-race-session", "operator"))
    try:

        def produce() -> JobAccepted:
            return routing.enqueue("review_pdf", input_bytes=b"synthetic", keys_bytes=b"{}", filename="synthetic.pdf")

        def clear() -> dict[str, int]:
            clearing.set()
            return queue.clear()

        with ThreadPoolExecutor(max_workers=2) as pool:
            producer = pool.submit(copy_context().run, produce)
            assert copying.wait(10)
            consumer = pool.submit(copy_context().run, clear)
            assert clearing.wait(10)
            assert not consumer.done()
            release.set()
            submitted = producer.result(timeout=15)
            assert isinstance(submitted, JobAccepted)
            assert consumer.result(timeout=15) == {"deleted": 1, "pending": 0, "failed": 0}
        assert dependencies.job_repository().get(submitted.job_id).status == "expired"
        assert not store.exists(submitted.job_id, "input")
    finally:
        release.set()
        principal.reset(token)
        office_dependencies.office_repository.cache_clear()
        office_dependencies.office_store.cache_clear()
