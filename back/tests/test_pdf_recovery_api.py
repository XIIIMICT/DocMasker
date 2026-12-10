"""Recovery upload envelopes reject ambiguous and oversized input before enqueue."""

import pytest
from httpx2 import ASGITransport, AsyncClient

from src.config import Settings
from src.main import app
from src.pdf_ocr import router


@pytest.mark.parametrize(
    "files",
    [
        [],
        [("file", ("a.pdf", b"pdf"))],
        [("file", ("a.pdf", b"pdf")), ("file", ("b.pdf", b"pdf")), ("keys", ("keys.yaml", b"{}"))],
        [("archive", ("a.zip", b"zip")), ("keys", ("keys.yaml", b"{}"))],
    ],
)
async def test_invalid_upload_envelope_has_no_job(files, monkeypatch):
    def forbidden(*args: object, **kwargs: object) -> None:
        pytest.fail("ambiguous input reached queue")

    monkeypatch.setattr(router, "enqueue_from_path", forbidden)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/api/restore-pdf", files=files)
    assert response.status_code == 422


async def test_actual_streamed_pdf_limit_cleans_staging(monkeypatch, tmp_path):
    import src.uploads

    settings = Settings(_env_file=None, DATABASE_URL="postgresql+psycopg://localhost/unused", JOBS_DIR=str(tmp_path))
    monkeypatch.setattr(src.uploads, "get_settings", lambda: settings)
    monkeypatch.setattr(router, "MAX_ARTIFACT_BYTES", 64)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/restore-pdf", files={"file": ("any-name.pdf", b"x" * 65), "keys": ("other-name.yaml", b"{}")}
        )
    assert response.status_code == 413
    assert response.json()["code"] == "pdf_recovery_limit"
    assert not list(tmp_path.rglob("*.upload"))
