"""Cross-process admission against the migrated PostgreSQL substrate."""

import fcntl
import socket
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import pytest

from src.config import Settings
from src.jobs.repository import JobRepository


@pytest.fixture
def parallel_repo(pg_url, clean_jobs, tmp_path):
    with ExitStack() as stack:
        roots = Path(stack.enter_context(TemporaryDirectory(prefix="dm")))
        values = {"DATABASE_URL": pg_url, "JOBS_DIR": str(tmp_path), "PARALLEL_PROCESSING": True}
        for index, alias in enumerate(
            (
                "ENHANCED_RUNNER_SOCKET",
                "ENHANCED_RUNNER_SOCKET_2",
                "BASIC_PDF_SOCKET",
                "ENHANCED_PDF_SOCKET",
                "STRICT_RUNNER_SOCKET",
                "STRICT_PDF_SOCKET",
            )
        ):
            root = roots / str(index)
            root.mkdir()
            endpoint = root / ("once.sock" if alias.startswith("STRICT") else "runner.sock")
            listener = stack.enter_context(socket.socket(socket.AF_UNIX))
            listener.bind(str(endpoint))
            listener.listen()
            pin = stack.enter_context((root / ".runner-alive").open("wb"))
            fcntl.flock(pin, fcntl.LOCK_EX)
            values[alias] = str(endpoint)
        settings = Settings.model_validate(values)
        repo = JobRepository(settings)
        stack.callback(repo.dispose)
        yield repo


def enqueue(repo, kind="office_review", profile="enhanced"):
    policy = {"policy_version": 1, "profile": profile} if profile else None
    job, _ = repo.create_staging(
        kind,
        max_active=16,
        max_attempts=3,
        cache_key=str(uuid4()),
        lane="enhanced" if profile == "enhanced" else "shared",
        processing_policy=policy,
    )
    repo.publish_staging(job.id, input_artifact="input", keys_artifact=None, ttl_seconds=300)
    return job.id


def claim(repo):
    return repo.claim_with_owner(concurrency=2, lease_seconds=300, lane="enhanced")


def test_two_independent_claimers_and_direct_share_capacity(parallel_repo):
    from src.errors import ApiError
    from src.jobs.capacity import direct_reservation

    repo = parallel_repo
    for _ in range(4):
        enqueue(repo)
    with ThreadPoolExecutor(4) as workers:
        results = list(workers.map(claim, [repo] * 4))
    admitted = [claim for result in results if result for _, claim in [result]]
    try:
        assert len(admitted) == 2
        assert {c.guard.slot for c in admitted} == {0, 1}
        with pytest.raises(ApiError), direct_reservation(repo, repo._settings, "pdf", "basic"):
            pytest.fail("over-admission")
    finally:
        for c in admitted:
            c.guard.close()


def test_direct_pdf_blocks_queue_across_profiles(parallel_repo):
    from src.jobs.capacity import direct_reservation

    enqueue(parallel_repo, "review_pdf")
    with direct_reservation(parallel_repo, parallel_repo._settings, "pdf", "basic"):
        assert claim(parallel_repo) is None
    pair = claim(parallel_repo)
    assert pair
    pair[1].guard.close()


def test_only_live_socket_is_eligible(parallel_repo):
    from src.jobs.capacity import available

    settings = parallel_repo._settings
    Path(settings.enhanced_runner_socket).unlink()
    assert not available(settings, "office", "enhanced", 0)
    for _ in range(2):
        enqueue(parallel_repo)
    result = claim(parallel_repo)
    assert result
    try:
        assert result[1].guard.slot == 1
        assert claim(parallel_repo) is None
        marker = Path(settings.enhanced_runner_socket_2).parent / ".runner-alive"
        marker.rename(marker.with_name(".detached"))
        marker.touch()
        assert not available(settings, "office", "enhanced", 1)
    finally:
        result[1].guard.close()


def test_stale_lease_cannot_reuse_orphaned_slot(parallel_repo):
    from sqlalchemy import select

    from src.jobs.schema import processing_reservations

    repo = parallel_repo
    identifier = enqueue(repo)
    pair = repo.claim_with_owner(concurrency=2, lease_seconds=-1, lane="enhanced")
    assert pair
    try:
        with repo._session() as session:
            row = session.execute(
                select(processing_reservations).where(processing_reservations.c.job_id == identifier)
            ).one()
        assert str(row.token) != pair[1].lease_token
        assert str(row.job_lease_token) == pair[1].lease_token
        assert claim(repo) is None
        assert repo.get(identifier).status == "queued"
    finally:
        pair[1].guard.close()
    retry = claim(repo)
    assert retry
    assert retry[0].id == identifier
    retry[1].guard.close()


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("parallel_enhanced_lane_limit", 1),
        ("parallel_enhanced_profile_limit", 1),
        ("parallel_native_limit", 1),
        ("parallel_total_limit", 1),
        ("parallel_memory_mb", 3071),
        ("parallel_cpu_millis", 2999),
        ("parallel_format_limits", {"rtf": 1}),
    ],
)
def test_configured_dimension_bounds_job_against_direct(parallel_repo, name, value):
    from src.jobs.capacity import direct_reservation

    repo = parallel_repo
    setattr(repo._settings, name, value)
    enqueue(repo)
    with direct_reservation(repo, repo._settings, "office", "enhanced", format_group="rtf"):
        assert claim(repo) is None
    pair = claim(repo)
    assert pair
    pair[1].guard.close()


def test_legacy_job_is_exclusive_without_policy_downgrade(parallel_repo):
    from src.errors import ApiError
    from src.jobs.capacity import direct_reservation, native_operation

    repo = parallel_repo
    identifier = enqueue(repo, "office_review", None)
    with direct_reservation(repo, repo._settings, "office", "enhanced"):
        assert repo.claim_with_owner(concurrency=2, lease_seconds=30) is None
    pair = repo.claim_with_owner(concurrency=2, lease_seconds=30)
    assert pair
    assert pair[0].id == identifier
    guard = pair[1].guard
    try:
        with guard.activate():
            with native_operation(repo._settings, "office", "strict") as current:
                assert current is guard
            with pytest.raises(ApiError), native_operation(repo._settings, "office", "enhanced"):
                pytest.fail("unexpected lane escalation")
        enqueue(repo)
        assert claim(repo) is None
    finally:
        guard.close()


def test_strict_office_and_pdf_share_profile_limit(parallel_repo, monkeypatch):
    from src.errors import ApiError
    from src.jobs.capacity import direct_reservation

    repo = parallel_repo
    repo._settings.parallel_shared_limit = 2
    repo._settings.parallel_cpu_millis = 4000
    with (
        direct_reservation(repo, repo._settings, "office", "strict"),
        pytest.raises(ApiError) as error,
        direct_reservation(repo, repo._settings, "pdf", "strict"),
    ):
        pytest.fail("strict profile oversubscription")
    assert error.value.status_code == 429
    Path(repo._settings.strict_pdf_socket).unlink()
    monkeypatch.setattr("src.jobs.capacity.STRICT_STARTUP_SECONDS", 0)
    with pytest.raises(ApiError) as unavailable, direct_reservation(repo, repo._settings, "pdf", "strict"):
        pytest.fail("strict profile fallback")
    assert unavailable.value.status_code == 503


def test_missing_strict_runner_has_bounded_queue_wait(parallel_repo, monkeypatch):
    repo = parallel_repo
    Path(repo._settings.strict_runner_socket).unlink()
    identifier = enqueue(repo, profile="strict")
    assert repo.claim_with_owner(concurrency=2, lease_seconds=30) is None
    assert repo.get(identifier).status == "queued"
    monkeypatch.setattr("src.jobs.capacity.STRICT_STARTUP_SECONDS", 0)
    assert repo.claim_with_owner(concurrency=2, lease_seconds=30) is None
    failed = repo.get(identifier)
    assert (failed.status, failed.error_code, failed.attempt) == ("failed", "native_unavailable", 0)


def test_new_strict_admission_resets_suspended_readiness_timer(parallel_repo, monkeypatch):
    from src.jobs.capacity import direct_reservation

    repo = parallel_repo
    identifier = enqueue(repo, profile="strict")
    Path(repo._settings.strict_runner_socket).unlink()
    assert repo.claim_with_owner(concurrency=2, lease_seconds=30) is None
    with direct_reservation(repo, repo._settings, "pdf", "strict"):
        assert repo.claim_with_owner(concurrency=2, lease_seconds=30) is None
    monkeypatch.setattr("src.jobs.capacity.STRICT_STARTUP_SECONDS", 0)
    assert repo.claim_with_owner(concurrency=2, lease_seconds=30) is None
    assert repo.get(identifier).status == "queued"
    assert repo.claim_with_owner(concurrency=2, lease_seconds=30) is None
    assert repo.get(identifier).error_code == "native_unavailable"


def test_delayed_release_cannot_retire_another_generation(parallel_repo):
    from sqlalchemy import select

    from src.jobs.capacity import direct_reservation, release
    from src.jobs.schema import processing_reservations

    repo = parallel_repo
    with direct_reservation(repo, repo._settings, "office", "enhanced") as first:
        original = first.reservation_token
    with direct_reservation(repo, repo._settings, "office", "enhanced") as second:
        assert second.reservation_token != original
        release(repo, repo._settings, first)
        with repo._session() as session:
            assert session.scalar(select(processing_reservations.c.token)) == second.reservation_token


def test_socket_pool_requires_distinct_roots_and_valid_format_caps(parallel_repo):
    from pydantic import ValidationError

    settings = parallel_repo._settings
    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            PARALLEL_PROCESSING=True,
            ENHANCED_RUNNER_SOCKET=settings.enhanced_runner_socket,
            ENHANCED_RUNNER_SOCKET_2=settings.enhanced_runner_socket,
        )
    with pytest.raises(ValidationError):
        Settings(_env_file=None, PARALLEL_FORMAT_LIMITS={"docx": 0})


def test_older_running_job_must_drain_before_direct_reservation(parallel_repo):
    from src.errors import ApiError
    from src.jobs.capacity import direct_reservation

    repo = parallel_repo
    enqueue(repo, profile=None)
    repo._settings.parallel_processing_enabled = False
    old = repo.claim_with_owner(concurrency=1, lease_seconds=30)
    assert old
    assert old[1].guard is None
    repo._settings.parallel_processing_enabled = True
    with pytest.raises(ApiError) as error, direct_reservation(repo, repo._settings, "office", "enhanced"):
        pytest.fail("untracked pre-upgrade work was ignored")
    assert error.value.status_code == 429
    repo.succeed(old[0].id, "result", ttl_seconds=60, claim=old[1])
    with direct_reservation(repo, repo._settings, "office", "enhanced") as guard:
        assert guard.slot == 0


def test_generic_limit_combines_distinct_in_process_formats(parallel_repo):
    from src.jobs.capacity import direct_reservation

    repo = parallel_repo
    repo._settings.parallel_format_limits = {"generic": 1}
    enqueue(repo, "review_xlsx")
    with direct_reservation(repo, repo._settings, "generic", "basic", format_group="txt"):
        assert claim(repo) is None
    pair = claim(repo)
    assert pair
    pair[1].guard.close()


def test_office_batch_consumes_zip_cap_only(parallel_repo):
    from src.errors import ApiError
    from src.jobs.capacity import direct_reservation

    repo = parallel_repo
    repo._settings.parallel_format_limits = {"rtf": 1, "zip": 1}
    enqueue(repo, "office_batch")
    with direct_reservation(repo, repo._settings, "office", "enhanced", format_group="rtf"):
        pair = claim(repo)
    assert pair
    try:
        with (
            pytest.raises(ApiError) as error,
            direct_reservation(repo, repo._settings, "office", "enhanced", format_group="zip"),
        ):
            pytest.fail("ZIP cap bypassed")
        assert error.value.status_code == 429
    finally:
        pair[1].guard.close()


async def test_direct_excel_database_outage_refuses_before_parser(tmp_path, monkeypatch, caplog):
    from unittest.mock import Mock

    from httpx2 import ASGITransport, AsyncClient

    from src.jobs import dependencies
    from src.main import app
    from src.masking import router

    # The empty Unix socket directory cannot contain a database listener.
    settings = Settings(
        _env_file=None,
        DATABASE_URL=f"postgresql+psycopg:///synthetic_outage?host={tmp_path}",
        PARALLEL_PROCESSING=True,
        ENHANCED_RUNNER_SOCKET=str(tmp_path / "first" / "runner.sock"),
        ENHANCED_RUNNER_SOCKET_2=str(tmp_path / "second" / "runner.sock"),
    )
    repo = JobRepository(settings)
    parser = Mock()
    monkeypatch.setattr(dependencies, "job_repository", lambda: repo)
    monkeypatch.setattr(router, "get_settings", lambda: settings)
    monkeypatch.setattr(router, "mask_xlsx_in_memory", parser)
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post("/api/mask-file", files={"file": ("same.xlsx", b"synthetic")})
    finally:
        repo.dispose()
    parser.assert_not_called()
    assert response.status_code == 503
    assert response.json() == {
        "code": "dependency_unavailable",
        "detail": "Хранилище заданий недоступно. Повторите позже.",
        "request_id": response.headers["X-Request-ID"],
    }
    assert str(tmp_path) not in caplog.text


def _claim_in_worker_process(settings, start, results, finish) -> None:
    from sqlalchemy import event

    from src.jobs.capacity import release

    repo = JobRepository(settings)
    backend_pids = set()

    @event.listens_for(repo._engine, "checkout")
    def record_backend(connection, _record, _proxy) -> None:
        backend_pids.add(connection.info.backend_pid)

    try:
        start.wait(timeout=20)
        pair = claim(repo)
        assert pair is not None
        job, owner = pair
        try:
            assert len(backend_pids) == 1
            results.put((backend_pids.pop(), owner.guard.slot))
            assert finish.wait(timeout=20)
            assert repo.request_cancel(job.id) == "cancelling"
            assert repo.acknowledge_cancel(job.id, owner)
        finally:
            release(repo, settings, owner.guard)
    finally:
        repo.dispose()


def test_independent_spawned_workers_share_two_slots(parallel_repo):
    import multiprocessing

    from sqlalchemy import distinct, func, select

    from src.jobs.capacity import release
    from src.jobs.schema import jobs, processing_reservations

    repo = parallel_repo
    submitted = [enqueue(repo) for _ in range(3)]
    ctx = multiprocessing.get_context("spawn")
    start = ctx.Barrier(3)
    finish = ctx.Event()
    results = ctx.Queue()
    workers = []
    try:
        for _ in range(2):
            worker = ctx.Process(target=_claim_in_worker_process, args=(repo._settings, start, results, finish))
            worker.start()
            workers.append(worker)
        start.wait(timeout=20)
        observed = [results.get(timeout=20) for _ in workers]
        assert len({backend for backend, _ in observed}) == 2
        assert {slot for _, slot in observed} == {0, 1}
        assert claim(repo) is None
        with repo._session() as session:
            running = jobs.c.status == "running"
            assert session.scalar(select(func.count(distinct(jobs.c.worker_id))).where(running)) == 2
            assert session.scalar(select(func.count(distinct(jobs.c.lease_token))).where(running)) == 2
            assert session.scalar(select(func.count(distinct(processing_reservations.c.job_id)))) == 2
        assert [repo.get(job).status for job in submitted].count("queued") == 1
    finally:
        finish.set()
        for worker in workers:
            worker.join(timeout=20)
            if worker.is_alive():
                worker.kill()
                worker.join(timeout=5)
        results.close()
        results.join_thread()

    assert all(worker.exitcode == 0 for worker in workers)
    with repo._session() as session:
        assert session.scalar(select(func.count()).select_from(processing_reservations)) == 0
    last = claim(repo)
    assert last is not None
    job, owner = last
    try:
        assert repo.get(job.id).attempt == 1
        assert [repo.get(identifier).status for identifier in submitted].count("cancelled") == 2
        assert claim(repo) is None
    finally:
        repo.request_cancel(job.id)
        repo.acknowledge_cancel(job.id, owner)
        release(repo, repo._settings, owner.guard)
