"""Acceptance checks for the authenticated durable PDF queue."""

import io
import json
import zipfile
from pathlib import Path

import pytest
from httpx2 import ASGITransport, AsyncClient

from src import uploads
from src.auth.context import Principal, principal
from src.config import Settings
from src.jobs import dependencies, routing
from src.main import app
from src.pdf_ocr import router


@pytest.fixture
def queue_settings(pg_url: str, clean_jobs: None, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Settings:
    settings = Settings(
        DATABASE_URL=pg_url,
        JOBS_DIR=str(tmp_path / "jobs"),
        BASIC_PDF_SOCKET=str(tmp_path / "basic-pdf" / "runner.sock"),
        ENHANCED_PDF_SOCKET=str(tmp_path / "enhanced-pdf" / "runner.sock"),
    )
    for module in (dependencies, routing, router, uploads):
        monkeypatch.setattr(module, "get_settings", lambda: settings)
    return settings


async def test_named_scans_are_visible_only_to_owner_and_cancelled_independently(queue_settings: Settings):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/api/review-pdf")).status_code == 401
        token = principal.set(Principal("operator-a", "session-a", "operator"))
        try:

            async def submit(name: str, profile: str) -> str:
                response = await client.post(
                    "/api/review-pdf",
                    data={"processing_profile": profile, "operator_queue": "true"},
                    files={"file": (name, b"%PDF-queue-fixture", "application/pdf")},
                )
                assert response.status_code == 202
                return response.json()["job_id"]

            a = await submit("first.pdf", "basic")
            b = await submit("second.pdf", "basic")
            c = await submit("restricted.pdf", "enhanced")
            assert await submit("first.pdf", "basic") == a
            assert len({a, b, c}) == 3
            overview = await client.get("/api/review-pdf")
            assert overview.status_code == 200
            assert overview.headers["cache-control"] == "no-store"
            documents = overview.json()["documents"]
            assert [(item["filename"], item["status"], item["profile"]) for item in documents] == [
                ("restricted.pdf", "queued", "enhanced"),
                ("second.pdf", "queued", "basic"),
                ("first.pdf", "queued", "basic"),
            ]
            assert set(documents[0]) == {
                "id",
                "filename",
                "status",
                "phase",
                "progress",
                "error_code",
                "expires_at",
                "profile",
            }

            other = principal.set(Principal("operator-b", "session-b", "operator"))
            try:
                assert (await client.get("/api/review-pdf")).json() == {"documents": []}
                assert (await client.get(f"/api/pdf-review/{a}")).status_code == 404
                assert (await client.delete(f"/api/jobs/{a}")).status_code == 404
                other_id = await submit("first.pdf", "basic")
                assert other_id != a
                assert [item["id"] for item in (await client.get("/api/review-pdf")).json()["documents"]] == [other_id]
            finally:
                principal.reset(other)

            assert (await client.delete(f"/api/jobs/{a}")).status_code == 204
            assert not dependencies.artifact_store().exists(a, "input")
            assert [item["id"] for item in (await client.get("/api/review-pdf")).json()["documents"]] == [c, b]
        finally:
            principal.reset(token)


async def test_rotation_is_owner_scoped_and_inherits_review_policy_and_expiry(queue_settings: Settings):
    repo = dependencies.job_repository()
    store = dependencies.artifact_store()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        token = principal.set(Principal("operator-a", "session-a", "operator"))
        try:
            source = await client.post(
                "/api/review-pdf",
                data={"processing_profile": "basic", "operator_queue": "true"},
                files={"file": ("rotate.pdf", b"%PDF-queue-fixture", "application/pdf")},
            )
            parent_id = source.json()["job_id"]
            parent = repo.claim_with_owner(lease_seconds=30, concurrency=2)
            assert parent is not None
            assert parent[0].id == parent_id
            package = io.BytesIO()
            with zipfile.ZipFile(package, "w") as archive:
                archive.writestr("review.json", json.dumps({"analysis_id": "a" * 64, "pages": [{}]}))
            store.write(parent_id, "result", package.getvalue())
            repo.succeed(parent_id, "result", ttl_seconds=55, claim=parent[1])
            parent_review = repo.get(parent_id)
            path = f"/api/pdf-review/{parent_id}/rotate"
            body = {"page": 1, "angle": 90, "analysis_id": "a" * 64}

            other = principal.set(Principal("operator-b", "session-b", "operator"))
            try:
                assert (await client.post(path, json=body)).status_code == 404
            finally:
                principal.reset(other)
            assert (await client.post(path, json={**body, "angle": 45})).status_code == 422
            assert (await client.post(path, json={**body, "processing_profile": "strict"})).status_code == 422
            stale = await client.post(path, json={**body, "analysis_id": "b" * 64})
            assert stale.status_code == 422
            assert stale.json()["code"] == "pdf_stale_review"
            accepted = await client.post(path, json=body)
            assert accepted.status_code == 202
            derived_id = accepted.json()["job_id"]
            derivative = repo.get(derived_id)
            assert derivative.processing_policy == parent_review.processing_policy
            assert derivative.expires_at == parent_review.expires_at
            derived = repo.claim_with_owner(lease_seconds=30, concurrency=2)
            assert derived is not None
            assert derived[0].id == derived_id
            store.write(derived_id, "result", b"private rotated fixture archive")
            repo.succeed(derived_id, "result", ttl_seconds=9999, claim=derived[1], expires_by=derivative.expires_at)
            assert repo.get(derived_id).expires_at == parent_review.expires_at
            rows = (await client.get("/api/review-pdf")).json()["documents"]
            assert [(item["id"], item["review_job_id"]) for item in rows] == [(parent_id, derived_id)]
        finally:
            principal.reset(token)
