"""Synthetic, source-bound monetary masking and reversible Excel exports."""

import json
from io import BytesIO
from typing import Never

import pytest
from httpx2 import ASGITransport, AsyncClient
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font

from src.main import app
from src.masking.executor import ExecutorBusyError
from src.masking.mapping import parse_keys_yaml, placeholders_from_document, validate_keys_yaml
from src.masking.rule_based import RuleBasedMasker
from src.masking.xlsx_money_export import MoneyExportReview
from src.masking.xlsx_service import (
    apply_xlsx_review_in_memory,
    preview_xlsx_in_memory,
    review_xlsx_in_memory,
    review_xlsx_preview_in_memory,
    unmask_xlsx_in_memory,
)


def fixture():
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Смета"
    sheet.append(["Цена, руб.", "Примечание"])
    sheet.append([1250.75, "Цена 1 250 руб.; договор № 1250; НДС 250 руб. при ставке 20%"])
    sheet.append([1250.75, None])
    sheet.append(["=A2+A3", None])
    sheet["A2"].number_format = '#,##0.00 "₽"'
    sheet["B2"].font = Font(bold=True)
    hidden = workbook.create_sheet("Архив")
    hidden.sheet_state = "hidden"
    hidden.append(["Цена, руб."])
    hidden.append([-5.25])
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def decisions(source):
    report = review_xlsx_in_memory(source, RuleBasedMasker())
    money = report["money_review"]
    assert isinstance(money, dict)
    proposals = report["proposals"]
    assert isinstance(proposals, list)
    payload = MoneyExportReview.model_validate(
        {
            "source_sha256": money["source_sha256"],
            "decisions": [
                {"id": item["id"], "decision": "rejected" if item["cell"] == "A3" else "accepted"}
                for item in money["candidates"]
            ],
        }
    )
    legacy = [{"id": item["id"], "decision": "rejected"} for item in proposals]
    return legacy, payload


def test_money_masks_exact_cells_and_text_occurrences_and_restores_numeric_types():
    source = fixture()
    legacy, payload = decisions(source)
    result, keys, _ = apply_xlsx_review_in_memory(source, legacy, RuleBasedMasker(), money_review=payload)
    workbook = load_workbook(BytesIO(result))
    assert workbook["Смета"]["A2"].value.startswith("[AMOUNT_")
    assert workbook["Смета"]["A2"].data_type == "s"
    assert workbook["Смета"]["A3"].value == 1250.75
    assert workbook["Смета"]["A4"].value == "[Скрытый расчёт]"
    text = workbook["Смета"]["B2"].value
    assert "1 250 руб." not in text
    assert "НДС 250 руб." not in text
    assert "договор № 1250" in text
    assert "20%" in text
    assert workbook["Архив"]["A2"].value.startswith("[AMOUNT_")
    assert workbook["Архив"].sheet_state == "hidden"
    assert workbook["Смета"]["B2"].font.bold
    restored = unmask_xlsx_in_memory(
        result, placeholders_from_document(validate_keys_yaml(keys.to_yaml())), keys_yaml=keys.to_yaml()
    )
    before, after = load_workbook(BytesIO(source)), load_workbook(BytesIO(restored))
    for sheet in before:
        for row in sheet:
            for cell in row:
                assert after[sheet.title][cell.coordinate].value == cell.value
                assert after[sheet.title][cell.coordinate].data_type == cell.data_type


def test_money_preview_and_export_use_identical_placeholders():
    source = fixture()
    legacy, payload = decisions(source)
    masker = RuleBasedMasker()
    preview = preview_xlsx_in_memory(source, legacy, masker, money_review=payload)
    display = review_xlsx_preview_in_memory(source, legacy, masker, money_review=payload, masked=True, decorate=False)
    result, keys, _ = apply_xlsx_review_in_memory(source, legacy, masker, money_review=payload)
    assert isinstance(preview["keys"], str)
    assert parse_keys_yaml(preview["keys"]) == parse_keys_yaml(keys.to_yaml())
    left, right = load_workbook(BytesIO(display)), load_workbook(BytesIO(result))
    assert [[cell.value for row in sheet for cell in row] for sheet in left] == [
        [cell.value for row in sheet for cell in row] for sheet in right
    ]


@pytest.mark.parametrize(
    "mutation", ["source", "unknown", "missing", "duplicate", "pending", "formula", "address", "range"]
)
async def test_server_rejects_stale_incomplete_or_formula_money_without_result(mutation):
    source = fixture()
    legacy, payload = decisions(source)
    raw = payload.model_dump()
    if mutation == "source":
        raw["source_sha256"] = "0" * 64
    elif mutation == "unknown":
        raw["decisions"][0]["id"] = "money:unknown"
    elif mutation == "missing":
        raw["decisions"].pop()
    elif mutation == "duplicate":
        raw["decisions"].append(raw["decisions"][0])
    elif mutation == "pending":
        raw["decisions"][0]["decision"] = "pending"
    elif mutation == "address":
        raw["decisions"][0]["cell"] = "Z99"
    elif mutation == "range":
        raw["decisions"][0]["range"] = {"start": 0, "end": 9999}
    else:
        report = review_xlsx_in_memory(source, RuleBasedMasker())["money_review"]
        assert isinstance(report, dict)
        formula = next(item for item in report["observations"] if item["kind"] == "formula")
        raw["decisions"].append({"id": formula["id"], "decision": "accepted"})
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/apply-xlsx-review",
            files={"file": ("synthetic.xlsx", source)},
            data={"decisions": json.dumps(legacy), "money_review": json.dumps(raw), "include_amounts": "true"},
        )
    assert response.status_code == 422
    assert response.headers["content-type"].startswith("application/json")


@pytest.mark.parametrize("endpoint", ["apply-xlsx-review", "preview-xlsx-review", "xlsx-money-impact"])
async def test_money_flag_is_required_and_executor_pressure_returns_429(monkeypatch, endpoint):
    source = fixture()
    legacy, payload = decisions(source)
    data = {"decisions": json.dumps(legacy), "money_review": payload.model_dump_json(), "include_amounts": "false"}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(f"/api/{endpoint}", files={"file": ("synthetic.xlsx", source)}, data=data)
    assert response.status_code == 422
    assert "Выявление сумм выключено" in response.json()["detail"]

    async def busy(*args: object, **kwargs: object) -> Never:
        raise ExecutorBusyError

    monkeypatch.setattr("src.masking.router.run_cpu", busy)
    data["include_amounts"] = "true"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(f"/api/{endpoint}", files={"file": ("synthetic.xlsx", source)}, data=data)
    assert response.status_code == 429
    assert "request_id" in response.json()
    assert "synthetic.xlsx" not in response.text


async def test_server_rejects_overlap_between_manual_mask_and_confirmed_money_atomically():
    from src.masking.schemas import XlsxTextAssignment

    source = fixture()
    workbook = load_workbook(BytesIO(source))
    value = workbook["Смета"]["B2"].value
    assignment = XlsxTextAssignment(
        sheet="Смета", axis="text", row=2, column=2, start=5, end=15, value=value, label="organization"
    )
    report = review_xlsx_in_memory(source, RuleBasedMasker(), [assignment])
    proposals = report["proposals"]
    assert isinstance(proposals, list)
    legacy = [{"id": item["id"], "decision": "accepted"} for item in proposals]
    _, money = decisions(source)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/apply-xlsx-review",
            files={"file": ("synthetic.xlsx", source)},
            data={
                "decisions": json.dumps(legacy),
                "assignments": json.dumps([assignment.model_dump()]),
                "money_review": money.model_dump_json(),
                "include_amounts": "true",
            },
        )
    assert response.status_code == 422
    assert "пересекается" in response.json()["detail"]
    assert response.headers["content-type"].startswith("application/json")
