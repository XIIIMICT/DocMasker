"""Server routing contracts for documents, PDF, text and packages."""

import io
import json
import mimetypes
import zipfile
from types import SimpleNamespace
from typing import Never

import pytest
from sqlalchemy import text

from src.config import Settings
from src.errors import ApiError
from src.jobs.repository import JobRepository
from src.office import engine_worker, isolated
from src.office.recovery import seal_pair
from src.pdf_ocr import router as pdf_router
from src.processing_profiles import ProfileUnavailableError, bind, load


def original_fixture(kind: str) -> bytes:
    if kind == "rtf":
        return rb"{\rtf1 Synthetic original}"
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("synthetic.txt", f"fixture for {kind}")
    return buffer.getvalue()


@pytest.mark.parametrize("kind", ["docx", "xlsx", "xlsm", "rtf", "txt", "zip", "pdf"])
@pytest.mark.parametrize("profile", ["basic", "enhanced", "strict"])
def test_versioned_policy_binding(kind, profile, tmp_path):
    settings = Settings(
        OFFICE_RUNNER_SOCKET=str(tmp_path / "basic" / "runner.sock"),
        ENHANCED_RUNNER_SOCKET=str(tmp_path / "enhanced" / "runner.sock"),
        STRICT_RUNNER_SOCKET=str(tmp_path / "strict" / "once.sock"),
        ENHANCED_PDF_SOCKET=str(tmp_path / "enhanced-pdf" / "runner.sock"),
        BASIC_PDF_SOCKET=str(tmp_path / "basic-pdf" / "runner.sock"),
        STRICT_PDF_SOCKET=str(tmp_path / "strict-pdf" / "once.sock"),
    )
    policy = bind(profile, kind, settings)
    assert load(policy.serialize()) == policy
    directory = profile if kind != "pdf" else f"{profile}-pdf"
    assert policy.socket(kind, settings) == tmp_path / directory / (
        "once.sock" if profile == "strict" else "runner.sock"
    )
    assert policy.lane == ("enhanced" if profile == "enhanced" else "shared")


@pytest.mark.parametrize("profile", ["enhanced", "strict"])
def test_missing_profile_does_not_use_shared_route(profile, tmp_path):
    settings = Settings(OFFICE_RUNNER_SOCKET=str(tmp_path / "basic" / "runner.sock"))
    with pytest.raises(ApiError) as error:
        bind(profile, "zip", settings)
    assert error.value.code == "profile_unavailable"
    with pytest.raises(ProfileUnavailableError):
        load({"profile": profile, "policy_version": 1}).socket("zip", settings)


@pytest.mark.parametrize(
    "snapshot", [{}, {"profile": "enhanced", "policy_version": 3}, {"profile": "other", "policy_version": 1}]
)
def test_invalid_snapshot_cannot_downgrade(snapshot):
    with pytest.raises(ValueError, match="invalid_processing_"):
        load(snapshot)


def test_enhanced_jobs_cannot_be_claimed_by_shared_worker(pg_url, clean_jobs):
    repo = JobRepository(Settings(DATABASE_URL=pg_url))
    try:
        policy = {"profile": "enhanced", "policy_version": 1}
        job, created = repo.create_staging(
            "office_batch",
            max_active=3,
            max_attempts=1,
            cache_key="synthetic-pair",
            lane="enhanced",
            processing_policy=policy,
        )
        assert created
        shared_job, also_created = repo.create_staging(
            "office_batch", max_active=3, max_attempts=1, cache_key="synthetic-pair"
        )
        assert also_created
        assert shared_job.id != job.id
        for item in (job, shared_job):
            repo.publish_staging(item.id, input_artifact="input", keys_artifact=None, ttl_seconds=300)
        shared_claim = repo.claim_with_owner(lease_seconds=30, concurrency=1)
        assert shared_claim is not None
        assert shared_claim[0].id == shared_job.id
        enhanced_claim = repo.claim_with_owner(lease_seconds=30, concurrency=1, lane="enhanced")
        assert enhanced_claim is not None
        assert enhanced_claim[0].id == job.id
        assert enhanced_claim[0].processing_policy == policy
    finally:
        repo.dispose()


def test_enhanced_job_expires_without_a_fallback_claim(pg_url, clean_jobs):
    repo = JobRepository(Settings(DATABASE_URL=pg_url))
    try:
        job, _ = repo.create_staging(
            "office_batch", max_active=3, max_attempts=1, cache_key="synthetic-wait", lane="enhanced"
        )
        repo.publish_staging(job.id, input_artifact="input", keys_artifact=None, ttl_seconds=300)
        with repo.engine.begin() as conn:
            conn.execute(text("UPDATE jobs SET queue_expires_at = now() - interval '1 second'"))
        assert repo.claim_with_owner(lease_seconds=30, concurrency=1, lane="enhanced") is None
        assert repo.claim_with_owner(lease_seconds=30, concurrency=1) is None
        assert repo.expire_queued(queue_wait_seconds=300) == 1
        assert repo.get(job.id).error_code == "queue_timeout"
    finally:
        repo.dispose()


def test_pdf_export_uses_persisted_policy(monkeypatch, tmp_path):
    policy = {"profile": "strict", "policy_version": 1}
    settings = Settings(
        OFFICE_RUNNER_SOCKET=str(tmp_path / "basic" / "runner.sock"),
        STRICT_RUNNER_SOCKET=str(tmp_path / "strict" / "once.sock"),
        STRICT_PDF_SOCKET=str(tmp_path / "strict-pdf" / "once.sock"),
    )
    repository = SimpleNamespace(
        get=lambda _identifier: SimpleNamespace(kind="review_pdf", has_result=True, processing_policy=policy)
    )
    monkeypatch.setattr(pdf_router, "job_repository", lambda: repository)
    monkeypatch.setattr(pdf_router, "get_settings", lambda: settings)
    restored_policy = pdf_router._review_policy("synthetic")
    assert restored_policy is not None
    assert restored_policy.profile == "strict"
    policy["policy_version"] = 9
    with pytest.raises(ApiError) as error:
        pdf_router._review_policy("synthetic")
    assert error.value.code == "profile_unavailable"


def test_worker_uses_the_bound_socket_only(monkeypatch, tmp_path):
    basic = tmp_path / "basic" / "runner.sock"
    enhanced = tmp_path / "enhanced" / "runner.sock"
    enhanced.parent.mkdir()
    settings = Settings(OFFICE_RUNNER_SOCKET=str(basic), ENHANCED_RUNNER_SOCKET=str(enhanced))
    monkeypatch.setattr(isolated, "get_settings", lambda: settings)
    attempts = []

    def refuse(path, **_kwargs: object) -> Never:
        attempts.append(path)
        raise FileNotFoundError

    monkeypatch.setattr(isolated, "_runner_connection", refuse)
    with pytest.raises(isolated.OfficeNativeError, match="native_unavailable"):
        isolated.run(b"PK synthetic", {"kind": "zip", "action": "batch"}, policy=bind("enhanced", "zip", settings))
    assert attempts == [enhanced]
    assert not list(enhanced.parent.iterdir())


@pytest.mark.parametrize("kind", ["docx", "xlsx", "xlsm", "rtf"])
def test_protected_worker_recovers_exact_portable_bytes(kind, monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(mimetypes, "knownfiles", mimetypes.knownfiles)
    source = original_fixture(kind)
    masked = b"synthetic masked"
    (tmp_path / "input").write_bytes(masked)
    (tmp_path / "keys").write_bytes(seal_pair(source, masked, kind))
    (tmp_path / "request.json").write_text('{"kind":"portable","action":"restore_original","strict":true}')
    engine_worker.main()
    assert (tmp_path / "restored").read_bytes() == source
    assert (tmp_path / "extension").read_text() == kind


@pytest.mark.parametrize("damaged", [False, True])
def test_protected_batch_recovers_all_formats_or_emits_no_output(damaged, monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(mimetypes, "knownfiles", mimetypes.knownfiles)
    source = io.BytesIO()
    original = {}
    with zipfile.ZipFile(source, "w") as archive:
        for i, kind in enumerate(("docx", "xlsx", "xlsm", "rtf"), start=1):
            masked = f"synthetic masked {i}".encode()
            value = original_fixture(kind)
            name = f"document-{i:03d}"
            suffix = "xlsx" if kind in {"xlsx", "xlsm"} else "docx"
            archive.writestr(f"{name}.{suffix}", masked)
            archive.writestr(f"{name}.yaml", b"invalid" if damaged and i == 2 else seal_pair(value, masked, kind))
            original[f"original-{i:03d}.{kind}"] = value
    (tmp_path / "input").write_bytes(source.getvalue())
    (tmp_path / "request.json").write_text('{"kind":"zip","action":"restore_batch","strict":true}')
    engine_worker.main()
    if damaged:
        assert not (tmp_path / "restored").exists()
        assert json.loads((tmp_path / "batch-error.json").read_bytes()) == {
            "number": "002",
            "reason": "mismatched_pair",
        }
    else:
        with zipfile.ZipFile(tmp_path / "restored") as archive:
            assert {name: archive.read(name) for name in archive.namelist()} == original
