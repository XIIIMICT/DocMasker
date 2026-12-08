"""Selection profiles never configure detectors or store source values."""

import json
from copy import deepcopy

import pytest
from httpx2 import ASGITransport, AsyncClient
from test_review_types import synthetic

from src.main import app
from src.masking.profiles import SnapshotRequest, parse_snapshot, profile_catalogue, snapshot
from src.masking.review_types import ReviewTypesError, catalogue


@pytest.mark.parametrize("kind", ["docx", "xlsx", "pdf"])
def test_registry_projects_real_types_and_distinct_builtin_matrix(kind):
    value = profile_catalogue(kind)
    original = catalogue("docx" if kind == "pdf" else kind)
    ids = {item["id"] for item in original["labels"]}
    assert {item["id"] for item in value["attributes"]} == ids
    assert len(value["profiles"]) == 3
    assert {p["id"] for p in value["profiles"]} == {"ai", "external", "public"}
    expected = {"ai": ids - {"amount"}, "external": ids - {"organization", "amount"}, "public": ids}
    for profile in value["profiles"]:
        assert set(profile["attribute_ids"]) == expected[profile["id"]]
        assert profile["profile_version"] == 2
    assert "amount" not in original["default_types"]
    assert all(item["support_status"] == "supported" for item in value["attributes"])
    assert not {"birthdate", "password", "ip", "job_title"} & ids


@pytest.mark.parametrize("kind", ["docx", "xlsx", "pdf"])
def test_snapshot_is_a_full_independent_selection_and_strictly_matches_analysis(kind):
    request = SnapshotRequest(
        format=kind, profile_id="ai", profile_version=1, registry_version=1, attribute_ids=["amount", "person"]
    )
    value = snapshot(request)
    request.attribute_ids.clear()
    assert value["attribute_ids"] == ["person", "amount"]
    assert parse_snapshot(json.dumps(value), kind, ("person", "amount")) == value
    assert parse_snapshot(None, kind, None) is None
    changed = deepcopy(value)
    changed["attribute_ids"].append("email")
    with pytest.raises(ReviewTypesError):
        parse_snapshot(json.dumps(changed), kind, ("person", "amount"))
    with pytest.raises(ReviewTypesError):
        parse_snapshot(json.dumps(value), kind, ("person",))


@pytest.mark.parametrize(
    "changes",
    [
        {"attribute_ids": []},
        {"attribute_ids": ["secret"]},
        {"attribute_ids": ["person", "person"]},
        {"registry_version": 99},
        {"profile_version": 3},
        {"profile_id": "unknown"},
        {"profile_version": 0},
        {"source_text": "synthetic-only"},
    ],
)
async def test_invalid_profiles_return_safe_error(changes):
    value = {
        "format": "docx",
        "profile_id": "ai",
        "profile_version": 1,
        "registry_version": 1,
        "attribute_ids": ["person"],
    }
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/api/masking-profiles/snapshot", json={**value, **changes})
    assert response.status_code == 422
    assert set(response.json()) == {"code", "detail", "request_id"}
    assert "synthetic-only" not in response.text


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
async def test_analysis_captures_validated_snapshot_without_changing_legacy_identity(kind):
    value = snapshot(
        SnapshotRequest(format=kind, profile_id="ai", profile_version=1, registry_version=1, attribute_ids=["person"])
    )
    source = synthetic(kind)
    endpoint = "review-file" if kind == "docx" else "review-xlsx"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        legacy = await client.post(
            f"/api/{endpoint}", files={"file": (f"synthetic.{kind}", source)}, data={"selected_types": '["person"]'}
        )
        current = await client.post(
            f"/api/{endpoint}",
            files={"file": (f"synthetic.{kind}", source)},
            data={"selected_types": '["person"]', "profile_snapshot": json.dumps(value)},
        )
        wrong = await client.post(
            f"/api/{endpoint}",
            files={"file": (f"synthetic.{kind}", source)},
            data={"selected_types": '["snils"]', "profile_snapshot": json.dumps(value)},
        )
    assert legacy.status_code == current.status_code == 200
    assert legacy.json()["analysis"]["id"] == current.json()["analysis"]["id"]
    assert "profile_snapshot" not in legacy.json()["analysis"]
    assert current.json()["analysis"]["profile_snapshot"] == value
    assert wrong.status_code == 422


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
@pytest.mark.parametrize("key", ["ai", "external", "public"])
async def test_profile_matrix_routes_actual_detectors_without_acceptance(kind, key):
    profile = next(p for p in profile_catalogue(kind)["profiles"] if p["id"] == key)
    labels = profile["attribute_ids"]
    snap = snapshot(
        SnapshotRequest(format=kind, profile_id=key, profile_version=2, registry_version=1, attribute_ids=labels)
    )
    endpoint = "review-file" if kind == "docx" else "review-xlsx"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            f"/api/{endpoint}",
            files={"file": (f"synthetic.{kind}", synthetic(kind))},
            data={"selected_types": json.dumps(labels), "profile_snapshot": json.dumps(snap)},
        )
    assert response.status_code == 200
    result = response.json()
    assert result["analysis"]["selected_types"] == labels
    assert result["analysis"]["profile_snapshot"] == snap
    found = {p["label"] for p in result["proposals"]}
    assert ("organization" in found) == (key != "external")
    if kind == "docx":
        assert ("amount" in found) == (key == "public")
    else:
        assert bool(result["money_review"]) == (key == "public")
    assert all(not p.get("accepted", False) for p in result["proposals"])


def test_previous_builtin_snapshot_and_saved_custom_profile_are_not_rewritten():
    old = snapshot(
        SnapshotRequest(
            format="docx",
            profile_id="ai",
            profile_version=1,
            registry_version=1,
            attribute_ids=["amount", "organization"],
        )
    )
    assert parse_snapshot(json.dumps(old), "docx", ("organization", "amount")) == old
    custom = snapshot(
        SnapshotRequest(
            format="docx",
            profile_id="custom-11111111-1111-4111-8111-111111111111",
            profile_version=1,
            registry_version=1,
            attribute_ids=["amount"],
        )
    )
    assert custom["attribute_ids"] == ["amount"]
