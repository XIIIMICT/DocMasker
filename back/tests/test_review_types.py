"""Selective variants use immutable originals and keep legacy requests compatible."""

import hashlib
import json
from io import BytesIO

import pytest
from docx import Document
from httpx2 import ASGITransport, AsyncClient
from openpyxl import Workbook, load_workbook

from src.main import app
from src.masking.docx_service import apply_docx_review_in_memory, review_docx_in_memory, unmask_docx_in_memory
from src.masking.mapping import MaskKeys, placeholders_from_document, validate_keys_yaml
from src.masking.review_types import analysis_context, catalogue, selected_types
from src.masking.rule_based import RuleBasedMasker
from src.masking.variant_keys import VariantKeysError
from src.masking.xlsx_money_export import MoneyExportReview
from src.masking.xlsx_service import apply_xlsx_review_in_memory, review_xlsx_in_memory, unmask_xlsx_in_memory


def synthetic(kind):
    out = BytesIO()
    if kind == "docx":
        doc = Document()
        doc.add_paragraph("Иванов Иван Иванович. СНИЛС: 112-233-445 95. АО «Тестовая Компания». Цена 1 250 руб.")
        doc.save(out)
    else:
        book = Workbook()
        sheet = book.active
        sheet.title = "Тест"
        sheet.append(["ФИО", "СНИЛС", "Организация", "Цена, руб."])
        sheet.append(["Иванов Иван Иванович", "112-233-445 95", "АО «Тестовая Компания»", 1250])
        book.save(out)
    return out.getvalue()


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
@pytest.mark.parametrize("choice", ["all", "personal", "money", "person_snils"])
async def test_selected_types_filter_real_review_and_preserve_explicit_legacy_defaults(kind, choice):
    source = synthetic(kind)
    cat = catalogue(kind)
    labels = (
        [item["id"] for item in cat["labels"]]
        if choice == "all"
        else cat["personal_types"]
        if choice == "personal"
        else ["amount"]
        if choice == "money"
        else ["person", "snils"]
    )
    endpoint = "review-file" if kind == "docx" else "review-xlsx"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            f"/api/{endpoint}",
            files={"file": (f"synthetic.{kind}", source)},
            data={"selected_types": json.dumps(labels)},
        )
    assert response.status_code == 200
    payload = response.json()
    assert set(payload["analysis"]["selected_types"]) == set(labels)
    assert payload["analysis"]["source_sha256"] == hashlib.sha256(source).hexdigest()
    assert all(item["label"] in labels for item in payload["proposals"])
    if "person" in labels:
        assert any(item["label"] == "person" for item in payload["proposals"])
    if kind == "xlsx":
        assert bool(payload["money_review"]) == ("amount" in labels)
    elif "amount" in labels:
        assert any(item["label"] == "amount" for item in payload["proposals"])


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
@pytest.mark.parametrize("raw", ["[]", '["unknown"]', '"person"', '["person","person"]', ""])
async def test_empty_unknown_and_malformed_sets_are_not_everything(kind, raw):
    endpoint = "review-file" if kind == "docx" else "review-xlsx"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            f"/api/{endpoint}", files={"file": (f"synthetic.{kind}", synthetic(kind))}, data={"selected_types": raw}
        )
    assert response.status_code == 422
    assert set(response.json()) == {"code", "detail", "request_id"}


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
def test_two_source_variants_have_no_foreign_sections_and_reject_crossed_keys(kind):
    source = synthetic(kind)
    original_hash = hashlib.sha256(source).hexdigest()
    masker = RuleBasedMasker()
    results = []
    for chosen in [("person",), ("person", "amount")]:
        labels = selected_types(kind, chosen)
        context = analysis_context(source, kind, labels, [] if kind == "xlsx" else None)
        if kind == "docx":
            proposals, _ = review_docx_in_memory(source, masker, selected_types=labels)
            decisions = [{**item, "accepted": True} for item in proposals]
            masked, _, keys, _ = apply_docx_review_in_memory(
                source, decisions, MaskKeys(), selected_types=labels, analysis_id=context["id"]
            )
        else:
            review = review_xlsx_in_memory(source, masker, selected_types=labels)
            proposals = review["proposals"]
            assert isinstance(proposals, list)
            decisions = [{"id": item["id"], "decision": "accepted"} for item in proposals]
            money = review["money_review"]
            assert money is None or isinstance(money, dict)
            payload = (
                MoneyExportReview.model_validate(
                    {
                        "source_sha256": money["source_sha256"],
                        "decisions": [{"id": item["id"], "decision": "accepted"} for item in money["candidates"]],
                    }
                )
                if money
                else None
            )
            masked, keys, _ = apply_xlsx_review_in_memory(
                source, decisions, masker, money_review=payload, selected_types=labels, analysis_id=context["id"]
            )
        yaml = keys.to_yaml()
        parsed = validate_keys_yaml(yaml)
        assert "Организации" not in parsed
        assert "СНИЛС" not in parsed
        if "amount" not in labels:
            assert "Суммы" not in parsed
        placeholders = placeholders_from_document(parsed)
        restored = (
            unmask_docx_in_memory(masked, placeholders, keys_yaml=yaml)[0]
            if kind == "docx"
            else unmask_xlsx_in_memory(masked, placeholders, keys_yaml=yaml)
        )
        if kind == "docx":
            assert [p.text for p in Document(BytesIO(restored)).paragraphs] == [
                p.text for p in Document(BytesIO(source)).paragraphs
            ]
        else:
            assert list(load_workbook(BytesIO(restored)).active.values) == list(
                load_workbook(BytesIO(source)).active.values
            )
        results.append((masked, yaml))
    assert results[0][0] != results[1][0]
    for index in (0, 1):
        masked, _ = results[index]
        yaml = results[1 - index][1]
        placeholders = placeholders_from_document(validate_keys_yaml(yaml))
        restore = unmask_docx_in_memory if kind == "docx" else unmask_xlsx_in_memory
        with pytest.raises(VariantKeysError):
            restore(masked, placeholders, keys_yaml=yaml)
    assert hashlib.sha256(source).hexdigest() == original_hash


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
async def test_old_request_without_selection_keeps_its_original_response_and_money_default(kind):
    endpoint = "review-file" if kind == "docx" else "review-xlsx"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(f"/api/{endpoint}", files={"file": (f"synthetic.{kind}", synthetic(kind))})
    assert response.status_code == 200
    payload = response.json()
    if kind == "docx":
        assert isinstance(payload, list)
        assert not any(item["label"] == "amount" for item in payload)
    else:
        assert "analysis" not in payload
        assert payload["money_review"]["candidates"]


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
@pytest.mark.parametrize("mutation", ["types", "version", "manual_type"])
async def test_stale_analysis_and_disabled_manual_type_cannot_bypass_export(kind, mutation):
    source = synthetic(kind)
    labels = selected_types(kind, ["person"])
    context = analysis_context(source, kind, labels, [] if kind == "xlsx" else None)
    masker = RuleBasedMasker()
    if kind == "docx":
        proposals, _ = review_docx_in_memory(source, masker, selected_types=labels)
        decisions = [{**item, "accepted": True, "review_kind": "manual"} for item in proposals]
        if mutation == "manual_type":
            decisions[0]["label"] = "organization"
        data = {"decisions": json.dumps(decisions)}
    else:
        review = review_xlsx_in_memory(source, masker, selected_types=labels)
        proposals = review["proposals"]
        assert isinstance(proposals, list)
        data = {"decisions": json.dumps([{"id": item["id"], "decision": "accepted"} for item in proposals])}
        if mutation == "manual_type":
            data["assignments"] = json.dumps([{"sheet": "Тест", "axis": "column", "index": 1, "label": "organization"}])
    data["selected_types"] = json.dumps(["snils"] if mutation == "types" else list(labels))
    data["analysis_id"] = "0" * 64 if mutation == "version" else context["id"]
    endpoint = "apply-review" if kind == "docx" else "apply-xlsx-review"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(f"/api/{endpoint}", files={"file": (f"synthetic.{kind}", source)}, data=data)
    assert response.status_code == 422
    assert response.headers["content-type"].startswith("application/json")


async def test_xlsx_active_manual_type_overlap_is_visible_and_export_refuses_both():
    from src.masking.schemas import XlsxTextAssignment

    source = synthetic("xlsx")
    labels = selected_types("xlsx", ["person", "organization"])
    assignment = XlsxTextAssignment(
        sheet="Тест", axis="text", row=2, column=1, start=0, end=6, value="Иванов Иван Иванович", label="organization"
    )
    report = review_xlsx_in_memory(source, RuleBasedMasker(), [assignment], selected_types=labels)
    proposals = report["proposals"]
    assert isinstance(proposals, list)
    cell = [item for item in proposals if item["cell"] == "A2"]
    assert {item["label"] for item in cell} == {"person", "organization"}
    context = report["analysis"]
    assert isinstance(context, dict)
    with pytest.raises(ValueError, match="Overlapping"):
        apply_xlsx_review_in_memory(
            source,
            [{"id": item["id"], "decision": "accepted"} for item in proposals],
            RuleBasedMasker(),
            [assignment],
            selected_types=labels,
            analysis_id=context["id"],
        )


def test_money_only_keeps_dependency_safety_chart_rebuild_and_recovery():
    from pathlib import Path

    source = (Path(__file__).parents[2] / "front/e2e/fixtures/xlsx-money-cached-summary.xlsx").read_bytes()
    labels = selected_types("xlsx", ["amount"])
    report = review_xlsx_in_memory(source, RuleBasedMasker(), selected_types=labels)
    assert report["proposals"] == []
    money = report["money_review"]
    context = report["analysis"]
    assert isinstance(money, dict)
    assert isinstance(context, dict)
    payload = MoneyExportReview.model_validate(
        {
            "source_sha256": money["source_sha256"],
            "decisions": [
                {
                    "id": item["id"],
                    "decision": "accepted" if item["sheet"] == "Данные" and item["cell"] == "A2" else "rejected",
                }
                for item in money["candidates"]
            ],
        }
    )
    result, keys, _ = apply_xlsx_review_in_memory(
        source, [], RuleBasedMasker(), money_review=payload, selected_types=labels, analysis_id=context["id"]
    )
    book = load_workbook(BytesIO(result), data_only=True)
    assert book["Сводка"]["B4"].value == 100
    assert book["Данные"]["B2"].value == "[Скрытый расчёт]"
    from zipfile import ZipFile

    parsed_keys = validate_keys_yaml(keys.to_yaml())
    assert parsed_keys == {"Суммы": ["731942.17"]}
    assert "# xlsx-money-recovery-v1 " in keys.to_yaml()
    with ZipFile(BytesIO(result)) as masked_package:
        for name in masked_package.namelist():
            part = masked_package.read(name)
            assert b"731942.17" not in part
            assert b"732042.17" not in part
            assert b"xlsx-money-recovery-v1" not in part
    restored = unmask_xlsx_in_memory(
        result, placeholders_from_document(validate_keys_yaml(keys.to_yaml())), keys_yaml=keys.to_yaml()
    )
    assert load_workbook(BytesIO(restored), data_only=False)["Данные"]["A2"].value == 731942.17
    with ZipFile(BytesIO(source)) as before, ZipFile(BytesIO(restored)) as after:
        charts = [name for name in before.namelist() if "/charts/" in name]
        assert charts
        for name in charts:
            assert after.read(name) == before.read(name)


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
async def test_expired_variant_source_requires_upload_instead_of_silent_recreation(tmp_path, monkeypatch, kind):
    import os
    import time

    from src.masking.review_sessions import ReviewSessionStore

    store = ReviewSessionStore(tmp_path, ttl_seconds=1)
    original = tmp_path / "synthetic-upload"
    original.write_bytes(synthetic(kind))
    session = store.create(original, kind)
    path = store.root / f"{session}.{kind}"
    os.utime(path, (time.time() - 3, time.time() - 3))
    monkeypatch.setattr("src.masking.router.review_session_store", lambda: store)
    endpoint = "review-file" if kind == "docx" else "review-xlsx"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(f"/api/{endpoint}", data={"session_id": session, "selected_types": '["person"]'})
    assert response.status_code == 404
    assert "Загрузите документ заново" in response.json()["detail"]
    assert list(store.root.iterdir()) == []


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
def test_only_confirmed_active_attributes_become_keys_not_rejected_ones(kind):
    source = synthetic(kind)
    labels = selected_types(kind, ["person", "snils"])
    context = analysis_context(source, kind, labels, [] if kind == "xlsx" else None)
    masker = RuleBasedMasker()
    if kind == "docx":
        proposals, _ = review_docx_in_memory(source, masker, selected_types=labels)
        choices = [{**item, "accepted": item["label"] == "person"} for item in proposals]
        _, _, keys, _ = apply_docx_review_in_memory(source, choices, selected_types=labels, analysis_id=context["id"])
    else:
        report = review_xlsx_in_memory(source, masker, selected_types=labels)
        proposals = report["proposals"]
        assert isinstance(proposals, list)
        choices = [
            {"id": item["id"], "decision": "accepted" if item["label"] == "person" else "rejected"}
            for item in proposals
        ]
        _, keys, _ = apply_xlsx_review_in_memory(
            source, choices, masker, selected_types=labels, analysis_id=context["id"]
        )
    assert validate_keys_yaml(keys.to_yaml()) == {"Физлица": ["Иванов Иван Иванович"]}


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
async def test_browser_multipart_crlf_keys_restore_the_exact_selected_variant(kind, monkeypatch):
    from unittest.mock import AsyncMock

    monkeypatch.setattr("src.masking.router._cache_get_async", AsyncMock(return_value=None))
    monkeypatch.setattr("src.masking.router._cache_file_async", AsyncMock())
    source = synthetic(kind)
    labels = selected_types(kind, ["person"])
    masker = RuleBasedMasker()
    context = analysis_context(source, kind, labels, [] if kind == "xlsx" else None)
    if kind == "docx":
        proposals, _ = review_docx_in_memory(source, masker, selected_types=labels)
        result, _, keys, _ = apply_docx_review_in_memory(
            source, [{**item, "accepted": True} for item in proposals], selected_types=labels, analysis_id=context["id"]
        )
    else:
        report = review_xlsx_in_memory(source, masker, selected_types=labels)
        proposals = report["proposals"]
        assert isinstance(proposals, list)
        result, keys, _ = apply_xlsx_review_in_memory(
            source,
            [{"id": item["id"], "decision": "accepted"} for item in proposals],
            masker,
            selected_types=labels,
            analysis_id=context["id"],
        )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/unmask-file",
            files={"file": (f"synthetic.{kind}", result)},
            data={"keys": keys.to_yaml().replace("\n", "\r\n")},
        )
    assert response.status_code == 200
