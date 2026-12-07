"""Synthetic opt-in money analysis, including previously queued job metadata."""

import json
from io import BytesIO
from typing import Never
from uuid import uuid4

import pytest
from httpx2 import ASGITransport, AsyncClient
from openpyxl import Workbook

from src.jobs.operations import execute
from src.jobs.storage import ArtifactStore
from src.main import app
from src.masking.rule_based import RuleBasedMasker
from src.masking.xlsx_service import review_xlsx_in_memory


def source():
    workbook = Workbook()
    workbook.active.append(["ФИО", "Цена, руб."])
    workbook.active.append(["Иванов Иван Иванович", 1250])
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def test_disabled_money_does_not_run_parser_or_change_legacy_proposals(monkeypatch):
    data = source()
    masker = RuleBasedMasker()
    original = review_xlsx_in_memory(data, masker)

    def forbidden(*args: object) -> Never:
        message = "Disabled money parser must not execute"
        raise AssertionError(message)

    monkeypatch.setattr("src.masking.xlsx_service.review_money", forbidden)
    disabled = review_xlsx_in_memory(data, masker, include_amounts=False)
    assert disabled["money_review"] is None
    assert disabled["proposals"] == original["proposals"]
    assert disabled["sheets"] == original["sheets"]


@pytest.mark.parametrize(
    ("metadata", "enabled"),
    [
        ([], True),
        ({"assignments": [], "include_amounts": False}, False),
        ({"assignments": [], "include_amounts": True}, True),
    ],
)
def test_worker_preserves_money_option_and_old_queued_jobs(tmp_path, metadata, enabled):
    store = ArtifactStore(tmp_path)
    job_id = str(uuid4())
    for suffix, value in [("kind", b"review_xlsx"), ("input", source()), ("keys", json.dumps(metadata).encode())]:
        store.write(job_id, suffix, value)
    result = json.loads(execute(store, job_id, progress=lambda *_: None)["review.json"])
    assert bool(result["money_review"]) is enabled
    if enabled:
        assert result["money_review"]["candidates"][0]["cell"] == "B2"


@pytest.mark.parametrize("enabled", [False, True])
async def test_http_money_option(enabled):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/review-xlsx",
            files={"file": ("synthetic.xlsx", source())},
            data={"include_amounts": str(enabled).lower()},
        )
    assert response.status_code == 200
    assert bool(response.json()["money_review"]) is enabled
