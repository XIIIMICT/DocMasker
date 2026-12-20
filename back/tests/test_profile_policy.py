"""Selection profiles stay separate from the rule and label catalogue."""

import json
from typing import Literal

import pytest
from httpx2 import ASGITransport, AsyncClient

from src.config import get_settings
from src.main import app
from src.masking.profiles import SnapshotRequest, parse_snapshot, profile_catalogue, snapshot
from src.masking.review_types import (
    ReviewTypesError,
    analysis_context,
    catalogue,
    parse_types,
    selected_types,
)


@pytest.mark.parametrize("kind", ["text", "docx", "xlsx"])
def test_category_catalogue_keeps_amounts_optional(kind: Literal["text", "docx", "xlsx"]) -> None:
    value = catalogue(kind)
    supported = {item["id"] for item in value["labels"]}

    assert {"person", "snils", "passport_ru", "bank_details", "amount"} <= supported
    assert "amount" not in value["default_types"]
    assert "organization" in value["default_types"]
    assert "organization" not in value["personal_types"]
    assert "amount" not in value["personal_types"]


def test_selected_types_reject_empty_unknown_and_duplicate_values() -> None:
    for values in ([], ["unknown"], ["person", "person"], "person"):
        with pytest.raises(ReviewTypesError):
            selected_types("docx", values)
    assert parse_types("docx", None) is None
    assert parse_types("docx", '["passport_ru", "snils"]') == ("snils", "passport_ru")
    with pytest.raises(ReviewTypesError):
        parse_types("docx", "not-json")


@pytest.mark.parametrize("kind", ["text", "docx", "xlsx", "pdf"])
def test_builtin_security_profiles_are_independent_of_category_defaults(
    kind: Literal["text", "docx", "xlsx", "pdf"],
) -> None:
    value = profile_catalogue(kind)
    ids = {item["id"] for item in value["attributes"]}
    profiles = {item["id"]: set(item["attribute_ids"]) for item in value["profiles"]}

    assert profiles["ai"] == ids - {"amount"}
    assert profiles["external"] == ids - {"organization", "amount"}
    assert profiles["public"] == ids
    assert value["format"] == kind
    assert {item["id"] for item in value["groups"]} == {
        "personal",
        "organizations",
        "financial",
        "contacts",
    }


def test_snapshot_is_immutable_and_must_match_format_registry_and_actual_selection() -> None:
    request = SnapshotRequest(
        format="docx",
        profile_id="ai",
        profile_version=2,
        registry_version=1,
        attribute_ids=["amount", "person"],
    )
    value = snapshot(request)
    request.attribute_ids.clear()

    assert value["attribute_ids"] == ["person", "amount"]
    assert parse_snapshot(json.dumps(value), "docx", ("person", "amount")) == value
    with pytest.raises(ReviewTypesError):
        parse_snapshot(json.dumps(value), "xlsx", ("person", "amount"))
    with pytest.raises(ReviewTypesError):
        parse_snapshot(json.dumps(value), "docx", ("person",))


def test_analysis_identity_binds_source_selection_format_and_profile_snapshot() -> None:
    source = b"synthetic document"
    chosen = selected_types("docx", ["person", "snils"])
    snapshot_value = snapshot(
        SnapshotRequest(
            format="docx",
            profile_id="ai",
            profile_version=2,
            registry_version=1,
            attribute_ids=list(chosen),
        )
    )
    baseline = analysis_context(source, "docx", chosen)
    bound = analysis_context(source, "docx", chosen, snapshot_value)

    assert baseline["id"] != bound["id"]
    assert bound["id"] != analysis_context(source + b" changed", "docx", chosen, snapshot_value)["id"]
    assert bound["id"] != analysis_context(source, "xlsx", selected_types("xlsx", chosen), snapshot_value)["id"]


async def test_profile_endpoints_publish_catalogue_and_reject_unknown_selection() -> None:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        catalogue_response = await client.get("/api/masking-profiles?format=docx")
        snapshot_response = await client.post(
            "/api/masking-profiles/snapshot",
            headers={"Origin": get_settings().auth_app_origin},
            json={
                "format": "docx",
                "profile_id": "ai",
                "profile_version": 2,
                "registry_version": 1,
                "attribute_ids": ["person", "passport_ru"],
            },
        )
        invalid_response = await client.post(
            "/api/masking-profiles/snapshot",
            headers={"Origin": get_settings().auth_app_origin},
            json={
                "format": "docx",
                "profile_id": "ai",
                "profile_version": 2,
                "registry_version": 1,
                "attribute_ids": ["person", "not-a-label"],
            },
        )

    assert catalogue_response.status_code == 200
    body = catalogue_response.json()
    assert {item["id"] for item in body["attributes"]} >= {"person", "amount", "passport_ru"}
    assert {item["id"]: set(item["attribute_ids"]) for item in body["profiles"]}["ai"] == {
        item["id"] for item in body["attributes"]
    } - {"amount"}
    assert snapshot_response.status_code == 200
    assert snapshot_response.json()["attribute_ids"] == ["person", "passport_ru"]
    assert invalid_response.status_code == 422
    assert set(invalid_response.json()) == {"code", "detail", "request_id"}


def _preset(kind: Literal["text", "docx"], key: str) -> dict:
    catalogue = profile_catalogue(kind)
    preset = next(item for item in catalogue["profiles"] if item["id"] == key)
    return snapshot(
        SnapshotRequest(
            format=kind,
            profile_id=key,
            profile_version=preset["profile_version"],
            registry_version=catalogue["registry_version"],
            attribute_ids=preset["attribute_ids"],
        )
    )


async def test_profile_changes_detection_on_the_same_text_without_mutating_the_default() -> None:
    text = "ООО «Ромашка». Итого 150 000 руб. mail@example.org"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for key in ("public", "external", "ai", None):
            data = {"text": text, "profile_snapshot": _preset("text", key) if key else None}
            response = await client.post("/api/mask", json=data)
            assert response.status_code == 200
            if key:
                assert response.json()["profile_snapshot"] == data["profile_snapshot"]
            else:
                assert "profile_snapshot" not in response.json()
            result = response.json()["text"]
            assert "[EMAIL_1]" in result
            assert ("[AMOUNT_1]" in result) == (key == "public")
            assert ("[ORGANIZATION_1]" in result) == (key != "external")


async def test_snapshot_is_validated_before_masking_and_never_accepted_for_restoration() -> None:
    valid = _preset("text", "public")
    wrong_format = _preset("docx", "public")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for value in (wrong_format, {**valid, "attribute_ids": ["email"]}, {**valid, "engine_version": "old"}):
            response = await client.post("/api/mask", json={"text": "test", "profile_snapshot": value})
            assert response.status_code == 422
            assert response.json()["code"] == "invalid_profile"
        for raw in ("{", "x" * 8193, json.dumps(valid)):
            response = await client.post(
                "/api/mask-file", data={"profile_snapshot": raw}, files={"file": ("sample.docx", b"test")}
            )
            assert response.status_code == 422
            assert response.json()["code"] == "invalid_profile"
        response = await client.post(
            "/api/jobs",
            data={"kind": "unmask_text", "keys": "{}", "text": "test", "profile_snapshot": json.dumps(valid)},
        )
        assert response.status_code == 422
        assert response.json()["code"] == "unexpected_profile"
