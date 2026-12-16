"""Wire-level staging and bounded archive failure regressions, without native mocks for pixels."""

import hashlib
import io
import uuid
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from httpx2 import ASGITransport, AsyncClient

from src.config import Settings
from src.jobs.repository import JobQueueFullError
from src.jobs.routing import accepted
from src.jobs.storage import ArtifactStore
from src.main import app
from src.pdf_ocr import recovery_jobs, router
from src.pdf_ocr.limits import PdfReviewError
lazy from src.jobs.schemas import JobAccepted


def archive(entries: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as output:
        for name, value in entries.items():
            output.writestr(name, value)
    return buffer.getvalue()


@pytest.mark.parametrize("review", [False, True])
def test_flat_archive_roundtrip_and_existing_file_refusal(tmp_path, review):
    entries = (
        {"review.json": b"{}", "page-0001.png": b"synthetic"}
        if review
        else {"masked.pdf": b"synthetic", "keys.yaml": b"{}"}
    )
    data = archive(entries)
    recovery_jobs.unpack(data, tmp_path, review=review)
    assert {file.name: file.read_bytes() for file in tmp_path.iterdir()} == entries
    # A stale workspace file may not be silently overwritten.
    with pytest.raises(PdfReviewError, match="pdf_invalid_keys"):
        recovery_jobs.unpack(data, tmp_path, review=review)


@pytest.mark.parametrize("case", ["empty", "wrong_path", "oversized", "encrypted", "truncated"])
def test_archive_inventory_refuses_before_reading_secrets(tmp_path, monkeypatch, case):
    entries = {"masked.pdf": b"synthetic", "keys.yaml": b"{}"}
    if case == "empty":
        entries = {}
    if case == "wrong_path":
        entries = {"../masked.pdf": b"synthetic", "keys.yaml": b"{}"}
    data = archive(entries)
    if case == "oversized":
        monkeypatch.setattr(recovery_jobs, "MAX_ARTIFACT_BYTES", 1)
    if case == "encrypted":
        raw = bytearray(data)
        offset = raw.index(b"PK\x01\x02")
        raw[offset + 8 : offset + 10] = (1).to_bytes(2, "little")
        data = bytes(raw)
    if case == "truncated":
        data = data[:10]
    with pytest.raises(PdfReviewError, match="pdf_invalid_keys"):
        recovery_jobs.unpack(data, tmp_path)
    assert not list(tmp_path.iterdir())


@pytest.fixture
def staged_api(tmp_path, monkeypatch):
    import src.uploads

    settings = Settings(_env_file=None, DATABASE_URL="postgresql+psycopg://localhost/unused", JOBS_DIR=str(tmp_path))
    monkeypatch.setattr(src.uploads, "get_settings", lambda: settings)
    return ArtifactStore(tmp_path)


@pytest.mark.parametrize("packed", [False, True])
async def test_pair_and_zip_staging_delegate_exact_bytes_then_clean(staged_api, tmp_path, monkeypatch, packed):
    calls = []
    job = accepted(str(uuid.uuid4()))

    def enqueue(kind: str, *, input_path: Path, input_digest: str, keys_bytes: bytes, policy=None, filename: str = "") -> JobAccepted:
        assert policy is None
        assert filename == ("renamed.zip" if packed else "one.pdf")
        data = input_path.read_bytes()
        assert input_digest == hashlib.sha256(data).hexdigest()
        calls.append((kind, data, keys_bytes))
        return job

    monkeypatch.setattr(router, "enqueue_from_path", enqueue)
    files = (
        {"archive": ("renamed.zip", b"zip-validation-deferred-to-child")}
        if packed
        else {"file": ("one.pdf", b"pdf-validation-deferred-to-child"), "keys": ("other.yml", b"{}")}
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/api/restore-pdf", files=files)
    assert response.status_code == 202
    assert response.json()["job_id"] == job.job_id
    assert calls == [
        (
            "restore_pdf",
            b"zip-validation-deferred-to-child" if packed else b"pdf-validation-deferred-to-child",
            b"archive" if packed else b"{}",
        )
    ]
    assert not list(tmp_path.glob(".upload-*"))


async def test_busy_recovery_cleans_both_uploaded_files(staged_api, tmp_path, monkeypatch):
    def busy(*args: object, **kwargs: object) -> None:
        raise JobQueueFullError

    monkeypatch.setattr(router, "enqueue_from_path", busy)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/restore-pdf", files={"file": ("one.pdf", b"pdf"), "keys": ("other.yaml", b"{}")}
        )
    assert response.status_code == 429
    assert response.json()["code"] == "pdf_busy"
    assert not list(tmp_path.glob(".upload-*"))


@pytest.mark.parametrize(
    ("body", "status"),
    [
        (b"bad-json", 422),
        (b"[]", 422),
        (b"{}", 422),
        (b" " * (2 * 1024**2 + 1), 413),
        (b'{"job_id":"synthetic","output_mode":"unknown"}', 422),
    ],
)
async def test_apply_invalid_envelopes_never_reach_export(body, status, monkeypatch):
    def forbidden(*args: object, **kwargs: object) -> None:
        pytest.fail("invalid envelope reached export")

    monkeypatch.setattr(router, "_apply", forbidden)
    monkeypatch.setattr(router, "_enqueue_export", forbidden)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/apply-pdf-review", content=body, headers={"Content-Type": "application/json"}
        )
    assert response.status_code == status


@pytest.mark.parametrize("reversible", [False, True])
async def test_existing_apply_mode_response_contract(staged_api, monkeypatch, reversible):
    job_id = str(uuid.uuid4())
    staged_api.write(job_id, "result", b"immutable-review-archive")
    staged_api.write(job_id, "keys", b"{}")
    monkeypatch.setattr(router, "artifact_store", lambda: staged_api)
    monkeypatch.setattr(
        router,
        "job_repository",
        lambda: SimpleNamespace(
            get=lambda _: SimpleNamespace(id=job_id, kind="review_pdf", has_result=True, processing_policy=None)
        ),
    )
    monkeypatch.setattr(router, "enqueue_from_path", lambda *_args, **_kwargs: accepted(job_id))
    monkeypatch.setattr(router, "_apply", lambda *_args: b"synthetic-irreversible-output")
    body = {"job_id": job_id, **({"output_mode": "reversible"} if reversible else {})}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/api/apply-pdf-review", json=body)
    if reversible:
        assert response.status_code == 202
        assert response.json()["job_id"] == job_id
    else:
        assert response.status_code == 200
        assert response.headers["content-type"] == "application/pdf"
        assert response.content == b"synthetic-irreversible-output"


@pytest.mark.parametrize(
    "case", ["wrong_source_kind", "restore_keys", "oversized_result", "unknown_result_kind", "invalid_page"]
)
async def test_private_artifact_refusals_are_classified(staged_api, monkeypatch, case):
    job_id = str(uuid.uuid4())
    kind = "review_pdf" if case == "wrong_source_kind" else ("restore_pdf" if case == "restore_keys" else "apply_pdf")
    staged_api.write(job_id, "result", archive({"masked.pdf": b"too-large", "keys.yaml": b"{}"}))
    monkeypatch.setattr(router, "artifact_store", lambda: staged_api)
    monkeypatch.setattr(
        router,
        "job_repository",
        lambda: SimpleNamespace(get=lambda _: SimpleNamespace(id=job_id, kind=kind, has_result=True)),
    )
    if case == "oversized_result":
        monkeypatch.setattr(router, "MAX_ARTIFACT_BYTES", 1)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        if case == "wrong_source_kind":
            response = await client.get(f"/api/pdf-results/{job_id}/pdf")
        elif case == "invalid_page":
            response = await client.get(f"/api/pdf-review/{job_id}/pages/0")
        else:
            suffix = "keys" if case == "restore_keys" else ("other" if case == "unknown_result_kind" else "pdf")
            response = await client.get(f"/api/pdf-results/{job_id}/{suffix}")
    assert response.status_code == 404


def test_unready_export_source_is_refused(monkeypatch):
    from src.errors import ApiError

    monkeypatch.setattr(
        router,
        "job_repository",
        lambda: SimpleNamespace(get=lambda _: SimpleNamespace(kind="apply_pdf", has_result=False)),
    )
    with pytest.raises(ApiError):
        router._enqueue_export({"job_id": "synthetic"})
