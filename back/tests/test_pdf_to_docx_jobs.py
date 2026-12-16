"""Disposable PostgreSQL integration for conversion admission, fencing and TTL."""

import io
import json
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import TYPE_CHECKING

import pytest
from httpx2 import ASGITransport, AsyncClient
from PIL import Image

from src.config import Settings
from src.jobs import dependencies, routing
from src.jobs.worker import Worker
from src.pdf_to_docx import jobs, router
from src.pdf_to_docx.harness import app
from src.pdf_to_docx.service import create_docx, sha

if TYPE_CHECKING:
    from src.jobs.models import Claim, Job, JobKind


@pytest.fixture
def durable(tmp_path, pg_url, clean_jobs, monkeypatch):
    settings = Settings(DATABASE_URL=pg_url, JOBS_DIR=str(tmp_path), CACHE_ENABLED=False)
    for module in ("src.config", "src.jobs.dependencies", "src.jobs.routing", "src.masking.executor", "src.uploads"):
        monkeypatch.setattr(f"{module}.get_settings", lambda: settings)
    dependencies.job_repository.cache_clear()
    dependencies.artifact_store.cache_clear()
    dependencies.result_cache.cache_clear()
    return settings


def fake_analysis(action, folder, *, progress=None, checkpoint=None):
    assert action == "analyze"
    if checkpoint:
        checkpoint()
    if progress:
        progress(45)
    Image.new("RGB", (40, 40), "white").save(folder / "page-0001.png")
    review = {
        "analysis_id": "bound",
        "source_sha256": sha(folder / "source.pdf"),
        "pages": [
            {
                "page": 1,
                "raster_sha256": sha(folder / "page-0001.png"),
                "status": "ready",
                "warnings": [],
                "blocks": [{"kind": "paragraph", "text": "Цена 1250 руб."}],
            }
        ],
    }
    (folder / "review.json").write_text(json.dumps(review))


def run_worker(settings, identifier):
    repo = dependencies.job_repository()
    claimed = repo.claim_with_owner(lease_seconds=30, concurrency=2)
    assert claimed is not None
    job, claim = claimed
    assert job.id == identifier
    Worker(settings, repo, dependencies.artifact_store()).run_one(identifier, claim)
    return repo.get(identifier)


@pytest.mark.parametrize(("first", "second"), [("review_pdf", "review_pdf_docx"), ("review_pdf_docx", "review_pdf")])
def test_both_pdf_kinds_queue_and_deduplicate_independently(durable, first, second):
    repo = dependencies.job_repository()
    original, created = repo.create_staging(first, max_active=16, max_attempts=3, cache_key="same")
    assert created
    attached, created = repo.create_staging(first, max_active=16, max_attempts=3, cache_key="same")
    assert not created
    assert attached.id == original.id
    other, created = repo.create_staging(second, max_active=16, max_attempts=3, cache_key="other")
    assert created
    assert other.id != original.id
    for job in (original, other):
        repo.publish_staging(job.id, input_artifact="input", keys_artifact=None, ttl_seconds=300)
    claim = repo.claim_with_owner(lease_seconds=30, concurrency=2)
    assert claim is not None
    assert claim[0].id == original.id
    assert repo.get(other.id).status == "queued"


def test_cross_kind_concurrent_claim_is_atomic(durable):
    repo = dependencies.job_repository()

    def enqueue(kind: JobKind) -> Job:
        job, created = repo.create_staging(kind, max_active=16, max_attempts=3, cache_key=kind)
        assert created
        return repo.publish_staging(job.id, input_artifact="input", keys_artifact=None, ttl_seconds=300)

    def claim(_: int) -> tuple[Job, Claim] | None:
        return repo.claim_with_owner(lease_seconds=30, concurrency=2)

    with ThreadPoolExecutor(max_workers=2) as pool:
        queued = list(pool.map(enqueue, ["review_pdf", "review_pdf_docx"]))
        claims = [result for result in pool.map(claim, range(2)) if result is not None]
    assert len(claims) == 1
    assert sorted(repo.get(job.id).status for job in queued) == ["queued", "running"]


async def test_real_job_routes_metadata_correction_and_private_temp_cleanup(durable, monkeypatch):
    monkeypatch.setattr(jobs, "run", fake_analysis)

    def fake_export(action, folder, *, checkpoint) -> None:
        assert action == "export"
        checkpoint()
        assert folder.parent == Path(durable.jobs_dir)
        assert folder.stat().st_mode & 0o777 == 0o700
        data = create_docx(folder, json.loads((folder / "request.json").read_bytes()))
        (folder / "recognized.docx").write_bytes(data)

    monkeypatch.setattr(router, "run", fake_export)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        submitted = await client.post("/api/pdf-to-docx", files={"file": ("synthetic.pdf", b"%PDF-synthetic")})
        assert submitted.status_code == 202
        accepted = submitted.json()
        identifier = accepted["job_id"]
        assert accepted["status_url"] == f"/api/jobs/{identifier}"
        assert (await client.get(f"/api/pdf-to-docx/{identifier}")).status_code == 404
        succeeded = run_worker(durable, identifier)
        assert succeeded.has_result
        assert succeeded.finished_at is not None
        assert succeeded.expires_at > succeeded.finished_at
        status = (await client.get(accepted["status_url"])).json()
        assert status["status"] == "succeeded"
        assert status["progress"] == 100
        metadata = await client.get(f"/api/pdf-to-docx/{identifier}")
        assert metadata.headers["cache-control"] == "no-store"
        review = metadata.json()
        assert (await client.get(f"/api/pdf-to-docx/{identifier}/pages/1")).status_code == 200
        assert (await client.get(f"/api/pdf-to-docx/{identifier}/pages/41")).status_code == 404
        assert (await client.get(f"/api/pdf-to-docx/{identifier}/pages/2")).status_code == 404
        path = f"/api/pdf-to-docx/{identifier}/docx"
        # A failed unacknowledged export cannot publish a valid Word.
        review["pages"][0].update(checked=True)
        result = await client.post(path, json=review)
        assert result.status_code == 200
        assert result.content.startswith(b"PK")
        assert not list(Path(durable.jobs_dir).glob(".pdf-docx-*-*"))  # noqa: ASYNC240 - inspect temporary test spool
        assert (await client.post(path, content=b"[]")).status_code == 422
        monkeypatch.setattr(router, "MAX_EDIT_BYTES", 10)
        assert (await client.post(path, content=b"x" * 11)).status_code == 413
        assert (
            await client.post("/api/api/pdf-to-docx", files={"file": ("synthetic.pdf", b"%PDF-x")})
        ).status_code == 404


def test_worker_cancel_checkpoint_never_publishes(durable, monkeypatch):
    repo = dependencies.job_repository()

    def cancel_during_analysis(action, folder, *, progress, checkpoint) -> None:
        repo.request_cancel(identifier)
        checkpoint()

    monkeypatch.setattr(jobs, "run", cancel_during_analysis)
    accepted = routing.enqueue("review_pdf_docx", input_bytes=b"%PDF-x", keys_bytes=b"{}")
    identifier = accepted.job_id
    result = run_worker(durable, identifier)
    assert result.status == "cancelled"
    assert not result.has_result
    assert not dependencies.artifact_store().exists(identifier, "result")
    assert not list(Path(durable.jobs_dir).glob(".pdf-docx-review-*"))


@pytest.mark.parametrize("status", ["expired", "cancelled", "failed", "running"])
def test_metadata_requires_succeeded_converter_job(tmp_path, monkeypatch, status):
    from types import SimpleNamespace

    monkeypatch.setattr(
        router,
        "job_repository",
        lambda: SimpleNamespace(get=lambda _: SimpleNamespace(kind="review_pdf_docx", has_result=False, status=status)),
    )
    with pytest.raises(router.ApiError) as caught:
        router._entry("unavailable", "review.json")
    assert caught.value.status_code == 404


@pytest.mark.parametrize("names", [["../review.json"], ["other.json"], ["page-0001.png"]])
def test_archive_inventory_rejects_noncanonical_entries(names):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name in names:
            archive.writestr(name, b"{}")
    with zipfile.ZipFile(io.BytesIO(buffer.getvalue())) as archive, pytest.raises(ValueError, match=r".+"):
        router._inventory(archive)
