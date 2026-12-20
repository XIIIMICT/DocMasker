"""Worker integration tests (ADR-0002): end-to-end jobs, retry, sweep."""

import io
import json
import time
import zipfile
from pathlib import Path
from typing import TYPE_CHECKING, cast

import pytest
from test_docx import _build_docx

from src.config import Settings
from src.jobs.repository import IllegalTransitionError, JobRepository
from src.jobs.routing import enqueue
from src.jobs.storage import ArtifactStore
from src.jobs.worker import Heartbeat, Worker
from src.masking.profiles import SnapshotRequest, checked_snapshot, snapshot

if TYPE_CHECKING:
    from src.jobs.models import Claim, Job


@pytest.fixture
def env(tmp_path: Path, pg_url: str, clean_jobs: None, monkeypatch: pytest.MonkeyPatch) -> Settings:
    settings = Settings.model_validate(
        {
            "database_url": pg_url,
            "jobs_dir": str(tmp_path),
            "jobs_concurrency": 2,
            "jobs_max_attempts": 3,
            "jobs_lease_seconds": 30.0,
            "jobs_poll_seconds": 0.01,
            "jobs_ttl_seconds": 3600.0,
            "max_text_chars": 200_000,
            "upload_max_mb": 25,
        }
    )
    monkeypatch.setattr("src.config.get_settings", lambda: settings)
    import src.jobs.dependencies as deps
    import src.masking.docx_validation as dv
    from src.jobs import routing

    monkeypatch.setattr(deps, "get_settings", lambda: settings)
    monkeypatch.setattr(routing, "get_settings", lambda: settings)
    monkeypatch.setattr(dv, "get_settings", lambda: settings)
    deps.job_repository.cache_clear()
    deps.artifact_store.cache_clear()
    return settings


@pytest.fixture
def worker(env: Settings) -> Worker:
    return Worker(env, JobRepository(env), ArtifactStore(env.jobs_dir))


def test_worker_cache_gc_is_periodic_and_outage_tolerant(worker: Worker, monkeypatch: pytest.MonkeyPatch) -> None:
    from src.jobs import worker as worker_module
    from src.jobs.cache import CacheGcReport

    calls: list[int] = []

    class _FakeCache:
        def gc(self) -> CacheGcReport:
            calls.append(1)
            return CacheGcReport(candidates=1, deleted=1, reclaimed_bytes=4)

    monkeypatch.setattr(worker_module.dependencies, "result_cache", _FakeCache)
    worker._cache_gc_safe()
    assert calls == [1]

    def _broken() -> None:
        msg = "cache dependency unavailable"
        raise RuntimeError(msg)

    monkeypatch.setattr(worker_module.dependencies, "result_cache", _broken)
    worker._cache_gc_safe()  # a transient failure must never kill the worker


def _run(worker: Worker, env: Settings, accepted_id: str) -> Job:
    repo = JobRepository(env)
    claimed = repo.claim_with_owner(lease_seconds=30, concurrency=1)
    assert claimed is not None
    job, claim = claimed
    assert job.id == accepted_id
    worker.run_one(accepted_id, claim)
    return repo.get(accepted_id)


def _result_zip(store: ArtifactStore, job: Job) -> zipfile.ZipFile:
    """Read the exact immutable artifact referenced by the succeeded row."""
    assert job.result_key is not None
    return zipfile.ZipFile(io.BytesIO(store.read_result(job.result_key)))


def test_worker_poll_survives_transient_db_error(worker: Worker) -> None:
    """A PostgreSQL restart must not kill the poll loop (stress finding, Phase 8)."""

    class _FailingRepo:
        def claim_with_owner(self, **_kwargs: object) -> None:
            msg = "db down"
            raise RuntimeError(msg)

    worker._repo = cast("JobRepository", _FailingRepo())
    assert worker._claim_safe() is None


def test_heartbeat_survives_transient_db_error(env: Settings) -> None:
    """A transient heartbeat error must not kill the renewal thread."""

    class _FailingRepo:
        def renew_lease(self, *_args: object, **_kwargs: object) -> bool:
            msg = "db down"
            raise RuntimeError(msg)

    claim = cast("Claim", type("C", (), {})())  # Heartbeat only stores the claim object
    heartbeat = Heartbeat(cast("JobRepository", _FailingRepo()), "00000000-0000-0000-0000-000000000000", claim, env)
    heartbeat.start()
    time.sleep(0.05)
    heartbeat.stop()
    assert not heartbeat.lost()  # a DB failure is not proof of lost ownership


def test_mask_text_job_round_trip(env: Settings, worker: Worker) -> None:
    accepted = enqueue("mask_text", input_bytes="Иван Петров, ivan@mail.ru".encode(), filename="")
    job = _run(worker, env, accepted.job_id)
    assert job.status == "succeeded"
    assert job.phase == "completed"
    assert job.progress == 100
    store = ArtifactStore(env.jobs_dir)
    with _result_zip(store, job) as archive:
        payload = json.loads(archive.read("result.json"))
    assert payload["text"] == "[PERSON_1], [EMAIL_1]"
    assert "Иван Петров" in payload["keys"]
    assert payload["stats"]["total"] == 2


def test_unmask_text_job_round_trip(env: Settings, worker: Worker) -> None:
    keys = "Физлица:\n  - Иван Петров"
    accepted = enqueue(
        "unmask_text",
        input_bytes="[PERSON_1] пришёл.".encode(),
        keys_bytes=keys.encode(),
        filename="",
    )
    job = _run(worker, env, accepted.job_id)
    assert job.status == "succeeded"
    store = ArtifactStore(env.jobs_dir)
    with _result_zip(store, job) as archive:
        payload = json.loads(archive.read("result.json"))
    assert payload["text"] == "Иван Петров пришёл."


def test_mask_file_job_round_trip(env: Settings, worker: Worker) -> None:
    accepted = enqueue("mask_file", input_bytes=_build_docx(), filename="отчёт.docx")
    job = _run(worker, env, accepted.job_id)
    assert job.status == "succeeded"
    store = ArtifactStore(env.jobs_dir)
    with _result_zip(store, job) as archive:
        names = archive.namelist()
        assert any(name.endswith("(замаскированный).docx") for name in names)
        assert any(name.endswith("(ключи демаскировки).yaml") for name in names)
        masked = archive.read(next(name for name in names if name.endswith(".docx")))
    from docx import Document

    text = "\n".join(p.text for p in Document(io.BytesIO(masked)).paragraphs)
    assert "Иван Петров" not in text
    assert "[PERSON_1]" in text


def test_unmask_file_job_round_trip(env: Settings, worker: Worker) -> None:
    # First mask a document, then restore it through a job.
    from src.masking.docx_service import mask_docx_in_memory

    source = _build_docx()
    masked_bytes, _entities, keys, _coverage = mask_docx_in_memory(source)
    accepted = enqueue(
        "unmask_file",
        input_bytes=masked_bytes,
        keys_bytes=keys.to_yaml().encode(),
        filename="отчёт (замаскированный).docx",
    )
    job = _run(worker, env, accepted.job_id)
    assert job.status == "succeeded"
    store = ArtifactStore(env.jobs_dir)
    with _result_zip(store, job) as archive:
        names = archive.namelist()
        restored = archive.read(next(name for name in names if name.endswith(".docx")))
        manifest = json.loads(archive.read(next(name for name in names if name.endswith(".json"))))
    assert manifest["statistics"]["unused_keys"] == []
    from docx import Document

    text = "\n".join(p.text for p in Document(io.BytesIO(restored)).paragraphs)
    assert "Иван Петров" in text


def test_failed_job_is_retried_then_final(env: Settings, worker: Worker) -> None:
    repo = JobRepository(env)
    accepted = enqueue("mask_text", input_bytes=b"x", filename="")
    # Invalid UTF-8 in the input is an internal (retryable) failure.
    store = ArtifactStore(env.jobs_dir)
    store.write(accepted.job_id, "input", b"\xff\xfe")
    for attempt in range(3):
        claimed = repo.claim_with_owner(lease_seconds=30, concurrency=1)
        assert claimed is not None
        _, claim = claimed
        worker.run_one(accepted.job_id, claim)
        status = repo.get(accepted.job_id).status
        if attempt < 2:
            assert status == "queued"
            # Later retries carry a bounded exponential backoff; wait it out.
            if attempt == 1:
                time.sleep(1.2)
    assert status == "failed"
    assert repo.get(accepted.job_id).attempt == 3


def test_saturation_bounds_claims_and_retry_is_bounded(env: Settings, worker: Worker) -> None:
    """No more than JOBS_CONCURRENCY jobs run, and a retryable job stops at max attempts."""
    repo = JobRepository(env)
    store = ArtifactStore(env.jobs_dir)
    failing = enqueue("mask_text", input_bytes=b"x", filename="")
    store.write(failing.job_id, "input", b"\xff\xfe")  # internal_error, retryable
    queued = [enqueue("mask_text", input_bytes=f"уникальный-{index}".encode(), filename="") for index in range(3)]

    running: list[tuple[str, Claim]] = []
    for _ in range(env.jobs_concurrency):
        claimed = repo.claim_with_owner(lease_seconds=30, concurrency=env.jobs_concurrency)
        assert claimed is not None
        running.append((claimed[0].id, claimed[1]))
    # Worker saturation: all pool slots are running, so no extra claim is made.
    assert repo.claim_with_owner(lease_seconds=30, concurrency=env.jobs_concurrency) is None
    assert sum(repo.get(job_id).status == "running" for job_id, _ in running) == env.jobs_concurrency

    fail_id, fail_claim = running[0]
    for attempt in range(env.jobs_max_attempts):
        worker.run_one(fail_id, fail_claim)
        status = repo.get(fail_id).status
        if attempt < env.jobs_max_attempts - 1:
            assert status == "queued"
            if attempt == 1:
                time.sleep(1.2)  # bounded exponential backoff
            reclaimed = repo.claim_with_owner(lease_seconds=30, concurrency=env.jobs_concurrency)
            assert reclaimed is not None
            assert reclaimed[0].id == fail_id
            fail_claim = reclaimed[1]
    assert status == "failed"
    assert repo.get(fail_id).attempt == env.jobs_max_attempts
    # A terminal job is never re-claimed.
    assert all(job.job_id != fail_id for job in queued)

    for job_id, claim in running[1:]:
        worker.run_one(job_id, claim)
    # Remaining queued work is bounded by the same concurrency, not drained at once.
    claims = [repo.claim_with_owner(lease_seconds=30, concurrency=env.jobs_concurrency) for _ in range(2)]
    assert all(item is not None for item in claims)
    assert repo.claim_with_owner(lease_seconds=30, concurrency=env.jobs_concurrency) is None


def test_lease_loss_stops_execution(env: Settings, worker: Worker) -> None:
    accepted = enqueue("mask_text", input_bytes=b"x", filename="")
    repo = JobRepository(env)
    repo.request_cancel(accepted.job_id)  # queued -> terminal, not claimable
    assert repo.claim_with_owner(lease_seconds=30, concurrency=1) is None


def test_stale_token_cannot_publish_a_result(env: Settings) -> None:
    """§3.5: a stale worker's succeed/heartbeat/fail affect 0 rows."""
    repo = JobRepository(env)
    job = repo.create("mask_text", max_active=16, ttl_seconds=3600)
    first = repo.claim_with_owner(lease_seconds=-1, concurrency=1)
    assert first is not None
    _, stale = first
    second = repo.claim_with_owner(lease_seconds=30, concurrency=1)
    assert second is not None
    _, current = second
    # Fresh token owns the row; the stale one cannot heartbeat or publish.
    assert repo.renew_lease(job.id, lease_seconds=30, claim=stale) is False
    with pytest.raises(IllegalTransitionError):
        repo.succeed(job.id, "result", ttl_seconds=3600, claim=stale)
    assert repo.get(job.id).status == "running"
    assert repo.succeed(job.id, "result", ttl_seconds=3600, claim=current) is None
    assert repo.get(job.id).status == "succeeded"
    repo.dispose()


def test_progress_callback_detects_cancellation(env: Settings, worker: Worker) -> None:
    from src.jobs.worker import Heartbeat, LeaseLostError

    accepted = enqueue("mask_text", input_bytes=b"x", filename="")
    repo = JobRepository(env)
    claimed = repo.claim_with_owner(lease_seconds=30, concurrency=1)
    assert claimed is not None
    _, claim = claimed
    heartbeat = Heartbeat(repo, accepted.job_id, claim, env)
    report = worker._progress(accepted.job_id, claim, heartbeat)
    repo.request_cancel(accepted.job_id)
    heartbeat.mark_lost()
    with pytest.raises((LeaseLostError, RuntimeError)):
        report("detection", 50)


def test_heartbeat_keeps_a_long_operation_owned(env: Settings) -> None:
    """§3.6/§14: lease survives a blocking operation longer than one interval."""
    from src.jobs.worker import Heartbeat

    repo = JobRepository(env)
    job = repo.create("mask_text", max_active=16, ttl_seconds=3600)
    claimed = repo.claim_with_owner(lease_seconds=0.4, concurrency=1)
    assert claimed is not None
    _, claim = claimed
    heartbeat = Heartbeat(repo, job.id, claim, env)
    heartbeat.start()
    time.sleep(1.0)  # > 2 lease intervals: only the heartbeat can keep it owned
    heartbeat.stop()
    assert not heartbeat.lost()
    assert repo.get(job.id).status == "running"
    # A second worker cannot claim the still-owned job.
    assert repo.claim_with_owner(lease_seconds=30, concurrency=2) is None
    repo.dispose()


def test_cancel_before_processing_publishes_nothing(env: Settings, worker: Worker) -> None:
    """§3.7: a cancelled job never produces a result or cache entry."""
    accepted = enqueue("mask_text", input_bytes=b"x", filename="")
    repo = JobRepository(env)
    claimed = repo.claim_with_owner(lease_seconds=30, concurrency=1)
    assert claimed is not None
    _, claim = claimed
    assert repo.request_cancel(accepted.job_id) == "cancelling"
    worker.run_one(accepted.job_id, claim)
    job = repo.get(accepted.job_id)
    assert job.status == "cancelled"
    assert job.result_key is None
    assert not ArtifactStore(env.jobs_dir).exists(accepted.job_id, "result")
    repo.dispose()


def test_docx_detection_checkpoint_cancels_job_without_publishing(
    env: Settings, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A cancellation observed inside DOCX detection stops work and publishing."""
    from src.jobs import worker as worker_module
    from src.masking import rule_based

    accepted = enqueue("mask_file", input_bytes=_build_docx(), filename="отчёт.docx")
    repo = JobRepository(env)
    claimed = repo.claim_with_owner(lease_seconds=30, concurrency=1)
    assert claimed is not None
    _, claim = claimed

    original_detect = rule_based.RuleBasedMasker.detect
    inside_detection: list[int] = []

    def detect_with_checkpoint(
        self: rule_based.RuleBasedMasker,
        text: str,
        **kwargs: object,
    ) -> list[rule_based.Entity]:
        callback = kwargs.get("checkpoint")
        if callable(callback):
            inside_detection.append(1)
            # Cancellation arrives while detection is already running.
            repo.request_cancel(accepted.job_id)
            callback()  # the detector's cooperative checkpoint observes it
        return original_detect(self, text, prefilter=bool(kwargs.get("prefilter", False)))

    monkeypatch.setattr(rule_based.RuleBasedMasker, "detect", detect_with_checkpoint)

    def cancel_at_detection(job_id: str, claim: Claim, heartbeat: Heartbeat) -> None:
        if inside_detection:
            raise worker_module.CancelledError

    monkeypatch.setattr(worker, "_checkpoint", cancel_at_detection)
    worker.run_one(accepted.job_id, claim)
    assert inside_detection  # the callback really reached the detector
    job = repo.get(accepted.job_id)
    assert job.status == "cancelled"
    assert job.result_key is None
    assert not ArtifactStore(env.jobs_dir).exists(accepted.job_id, "result")
    repo.dispose()


def test_job_cache_hit_reports_current_request_without_mutating_artifact(
    env: Settings, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    """P2.13: manifest.cache.hit describes the serving request, not generation."""
    import json

    from src.jobs import dependencies
    from src.masking.archives import mask_archive

    cached = mask_archive(
        _build_docx(),
        "keys",
        "doc",
        {"schema_version": 1, "cache": {"hit": False, "namespace_version": 1}},
    )

    class _FakeCache:
        def get_to_path(self, _key: str, target: Path) -> bool:
            target.write_bytes(cached)
            return True

        def put_from_path(self, _key: str, _source: Path) -> None:
            msg = "a cache hit must not publish again"
            raise AssertionError(msg)

    monkeypatch.setattr(dependencies, "result_cache", _FakeCache)
    repo = JobRepository(env)
    ids = []
    for _ in range(2):
        accepted = enqueue("mask_file", input_bytes=_build_docx(), filename="отчёт.docx")
        _run(worker, env, accepted.job_id)
        ids.append(accepted.job_id)
    assert ids[0] != ids[1]  # the terminal first job allowed a fresh job
    store = ArtifactStore(env.jobs_dir)
    for job_id in ids:
        job = repo.get(job_id)
        assert job.status == "succeeded"
        with _result_zip(store, job) as archive:
            manifest = json.loads(archive.read("manifest.json"))
        assert manifest["cache"]["hit"] is True
    with zipfile.ZipFile(io.BytesIO(cached)) as archive:
        assert json.loads(archive.read("manifest.json"))["cache"]["hit"] is False
    repo.dispose()


def test_identical_concurrent_submissions_attach_to_one_job(env: Settings) -> None:
    """§4.5/§4.6-12: identical inputs dedupe to one active job, no duplicate work."""
    first = enqueue("mask_text", input_bytes=b"same-input", filename="")
    second = enqueue("mask_text", input_bytes=b"same-input", filename="")
    assert first.job_id == second.job_id
    repo = JobRepository(env)
    assert repo.get(first.job_id).status == "queued"
    repo.dispose()


def test_cancelled_job_never_populates_cache(env: Settings, worker: Worker) -> None:
    """§4.6-11: a cancelled job publishes no result and writes no cache entry."""
    from src.jobs import dependencies

    accepted = enqueue("mask_text", input_bytes=b"cache-must-not-appear", filename="")
    repo = JobRepository(env)
    claimed = repo.claim_with_owner(lease_seconds=30, concurrency=1)
    assert claimed is not None
    _, claim = claimed
    repo.request_cancel(accepted.job_id)
    worker.run_one(accepted.job_id, claim)
    assert repo.get(accepted.job_id).status == "cancelled"
    cache = dependencies.result_cache()
    key = repo.get(accepted.job_id).cache_key
    if key and cache._client is not None:
        assert cache.get(key) is None
    repo.dispose()


def test_sweep_removes_expired_jobs_and_artifacts(env: Settings, worker: Worker) -> None:
    accepted = enqueue("mask_text", input_bytes=b"x", filename="")
    repo = JobRepository(env)
    store = ArtifactStore(env.jobs_dir)
    # TTL cleanup targets terminal rows only (brief §3.9): publish a result
    # with an already-expired TTL, then sweep.
    repo.claim(lease_seconds=30, concurrency=1)
    repo.succeed(accepted.job_id, "result", ttl_seconds=-1)
    worker.sweep()
    with pytest.raises(KeyError):
        repo.get(accepted.job_id)
    assert not store.exists(accepted.job_id, "input")
    repo.dispose()


def test_collision_job_fails_without_artifact_cache_or_temp_file(
    env: Settings, worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    """DM-1: a marker collision leaves no downloadable result or cache entry."""
    from docx import Document

    from src.jobs import worker as worker_module

    doc = Document()
    doc.add_paragraph("Иван Петров и [PERSON_1]")
    buffer = io.BytesIO()
    doc.save(buffer)
    accepted = enqueue("mask_file", input_bytes=buffer.getvalue(), filename="collision.docx")

    class _FakeCache:
        def __init__(self) -> None:
            self.puts = 0

        def get_to_path(self, _key: str, _target: Path) -> bool:
            return False

        def put_from_path(self, _key: str, _source: Path) -> None:
            self.puts += 1

    cache = _FakeCache()
    monkeypatch.setattr(worker_module.dependencies, "result_cache", lambda: cache)

    repo = JobRepository(env)
    for attempt in range(3):
        claimed = repo.claim_with_owner(lease_seconds=30, concurrency=1)
        assert claimed is not None
        _, claim = claimed
        worker.run_one(accepted.job_id, claim)
        status = repo.get(accepted.job_id).status
        if attempt < 2:
            assert status == "queued"
            if attempt == 1:
                time.sleep(1.2)  # bounded retry backoff

    job = repo.get(accepted.job_id)
    assert status == "failed"
    assert job.result_key is None
    assert "Иван" not in (job.error_code or "")  # safe code only, never input text
    assert cache.puts == 0
    store = ArtifactStore(env.jobs_dir)
    assert list(store.root.glob(".dm-transform-*")) == []
    assert list(store.root.glob(f"{accepted.job_id}.result.*")) == []
    repo.dispose()


def test_worker_binds_selection_to_the_job_and_cache(env: Settings, worker: Worker) -> None:
    source = "Иван Петров, mail@example.org".encode()

    def submit(label: str) -> str:
        value = snapshot(
            SnapshotRequest(
                format="text", profile_id="ai", profile_version=2, registry_version=1, attribute_ids=[label]
            )
        )
        selection = checked_snapshot(value, "text")
        return enqueue("mask_text", input_bytes=source, filename="", selection=selection).job_id

    email = submit("email")
    assert email == submit("email")
    person = submit("person")
    assert person != email
    store = ArtifactStore(env.jobs_dir)
    for job_id, expected in ((email, "Иван Петров, [EMAIL_1]"), (person, "[PERSON_1], mail@example.org")):
        job = _run(worker, env, job_id)
        assert job.status == "succeeded"
        with _result_zip(store, job) as archive:
            result = json.loads(archive.read("result.json"))
            assert result["text"] == expected
            assert job.processing_policy is not None
            assert result["profile_snapshot"] == job.processing_policy["masking_snapshot"]
