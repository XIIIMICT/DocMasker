"""Office decisions are bounded before JSON parsing, including chunked requests."""

import json
from collections.abc import AsyncIterator
from typing import Any

from httpx2 import ASGITransport, AsyncClient

from src.main import app
from src.masking.profiles import SnapshotRequest, snapshot
from src.office import service
from src.office.limits import MAX_DECISION_BODY
from src.office.rtf_wire import MAX_INPUT

IDENTIFIER = "12345678-1234-4234-8234-123456789abc"


async def test_office_decision_stream_is_bounded_even_with_forged_length() -> None:
    async def oversized() -> AsyncIterator[bytes]:
        chunk = b"x" * 65536
        for _ in range(MAX_DECISION_BODY // len(chunk) + 1):
            yield chunk

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.patch(
            f"/api/office/documents/{IDENTIFIER}",
            content=oversized(),
            headers={"Content-Type": "application/json", "Content-Length": "1"},
        )
    assert response.status_code == 413
    assert response.json()["code"] == "decisions_too_large"
    assert "x" * 100 not in response.text


async def test_bounded_decision_request_keeps_the_json_contract(monkeypatch) -> None:
    calls = []

    def edit(owner: str, identifier: str, revision: int, decisions: list[dict[str, Any]]) -> dict[str, Any]:
        calls.append((owner, identifier, revision, decisions))
        return {
            "id": identifier,
            "kind": "docx",
            "state": "ready",
            "revision": revision + 1,
            "expires_at": None,
            "error_code": None,
            "error_detail": None,
            "review": None,
            "decisions": decisions,
            "processing": None,
            "processing_profile": "basic",
            "profile_snapshot": {},
        }

    monkeypatch.setattr(service, "edit", edit)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.patch(
            f"/api/office/documents/{IDENTIFIER}",
            json={"revision": 1, "decisions": [{"id": "synthetic", "accepted": True}]},
        )
    assert response.status_code == 200
    assert response.json()["revision"] == 2
    assert calls == [("test-subject", IDENTIFIER, 1, [{"id": "synthetic", "accepted": True}])]


async def test_rtf_upload_is_limited_before_converter_availability() -> None:
    profile = snapshot(
        SnapshotRequest(
            format="docx",
            profile_id="ai",
            profile_version=2,
            registry_version=1,
            attribute_ids=["person", "phone"],
        )
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/office/documents",
            data={"profile_snapshot": json.dumps(profile)},
            files={"file": ("synthetic.rtf", b"{\\rtf" + b"x" * MAX_INPUT)},
        )
    assert response.status_code == 413
    assert response.json()["code"] == "upload_too_large"
