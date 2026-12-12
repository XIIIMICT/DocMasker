"""Exercise the guarded format pilot with synthetic, in-memory HTTP uploads."""

from __future__ import annotations

import zipfile
from io import BytesIO
from typing import TYPE_CHECKING

import pytest
from fastapi import FastAPI
from httpx2 import ASGITransport, AsyncClient
from openpyxl import Workbook

from src import uploads
from src.config import Settings
from src.masking import docx_validation, review_sessions, router
from src.masking.review_sessions import ReviewSessionStore
from src.masking.xlsm_input import classify_excel_package

if TYPE_CHECKING:
    from pathlib import Path


def _staged_uploads(path: Path) -> list[Path]:
    return list(path.glob(".upload-*"))


def _zip(entries: dict[str, bytes]) -> bytes:
    buffer = BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, value in entries.items():
            archive.writestr(name, value)
    return buffer.getvalue()


@pytest.fixture
def pilot(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> tuple[FastAPI, Settings]:
    settings = Settings(_env_file=None, JOBS_DIR=str(tmp_path))
    for module in (uploads, router, docx_validation):
        monkeypatch.setattr(module, "get_settings", lambda: settings)
    store = ReviewSessionStore(tmp_path, ttl_seconds=3600)
    monkeypatch.setattr(router, "review_session_store", lambda: store)
    app = FastAPI()
    app.include_router(router.router)
    return app, settings


async def test_batch_is_default_off_then_lists_only_safe_metadata(
    pilot: tuple[FastAPI, Settings], tmp_path: Path
) -> None:
    app, settings = pilot
    package = _zip({"test.docx": b"synthetic", "memo.rtf": b"rtf", "note.txt": b"note"})
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        endpoint = "/review-batch/inspect"
        files = {"file": ("sample.zip", package)}
        assert (await client.post(endpoint, files=files)).status_code == 404
        settings.office_batch_preview_enabled = True
        result = await client.post(endpoint, files=files)
        assert result.status_code == 200
        assert result.headers["cache-control"] == "no-store"
        assert result.json()["entries"] == [
            {"id": 0, "name": "test.docx", "size": 9, "kind": "docx"},
            {"id": 1, "name": "memo.rtf", "size": 3, "kind": "rtf"},
            {"id": 2, "name": "note.txt", "size": 4, "kind": None},
        ]
        invalid = await client.post(endpoint, files={"file": ("file.zip", b"not a zip")})
        assert invalid.status_code == 422
    assert _staged_uploads(tmp_path) == []


def _xlsm() -> bytes:
    workbook = Workbook()
    base = BytesIO()
    workbook.save(base)
    workbook.close()
    with zipfile.ZipFile(base) as archive:
        parts = {name: archive.read(name) for name in archive.namelist()}
    parts["[Content_Types].xml"] = parts["[Content_Types].xml"].replace(
        b"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
        b"application/vnd.ms-excel.sheet.macroEnabled.main+xml",
    )
    return _zip(parts)


async def test_xlsm_is_default_off_and_stores_canonical_xlsx(pilot: tuple[FastAPI, Settings], tmp_path: Path) -> None:
    app, settings = pilot
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        files = {"file": ("test.xlsm", _xlsm())}
        assert (await client.post("/review-session", files=files)).status_code == 422
        settings.xlsm_review_import_enabled = True
        response = await client.post("/review-session", files=files)
        assert response.status_code == 200
    canonical = review_sessions.ReviewSessionStore(tmp_path, ttl_seconds=3600).read(
        response.json()["session_id"], "xlsx"
    )
    assert classify_excel_package(canonical, 1024 * 1024) == "xlsx"
    assert _staged_uploads(tmp_path) == []
