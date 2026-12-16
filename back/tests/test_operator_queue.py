"""Acceptance checks for the authenticated durable PDF queue."""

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
