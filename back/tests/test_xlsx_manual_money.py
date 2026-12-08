"""Synthetic manual amounts: exact source binding and reversible safe export."""

import hashlib
import json
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from defusedxml.ElementTree import fromstring
from httpx2 import ASGITransport, AsyncClient
from openpyxl import Workbook, load_workbook
from openpyxl.chart import BarChart, Reference

from src.main import app
from src.masking.rule_based import RuleBasedMasker
from src.masking.xlsx_manual_money import ManualMoneySelection, manual_money_candidate
from src.masking.xlsx_money_export import MoneyExportReview
from src.masking.xlsx_service import (
    apply_xlsx_review_in_memory,
    review_xlsx_in_memory,
    unmask_xlsx_in_memory,
    xlsx_money_export_impact,
)


def source():
    w = Workbook()
    s = w.active
    s.title = "Тест"
    s.append(["Величина", "Расчёт"])
    s.append([731942.17, "=A2*0.2"])
    s.append([100, "=A3*0.2"])
    s.append(["=SUM(A2:A3)"])
    s["C2"] = "📎 значение 1 350,25; остаток 50"
    s["D2"] = "е\u0308 1,250"
    s["E2"] = "Первая"
    s["E3"] = "Вторая"
    c = BarChart()
    c.add_data(Reference(s, min_col=1, min_row=2, max_row=3))
    c.set_categories(Reference(s, min_col=5, min_row=2, max_row=3))
    s.add_chart(c, "F1")
    out = BytesIO()
    w.save(out)
    return out.getvalue()


def payload(data, selections, decision="accepted"):
    w = load_workbook(BytesIO(data))
    items = [manual_money_candidate(data, w, s) for s in selections]
    return MoneyExportReview.model_validate(
        {
            "source_sha256": hashlib.sha256(data).hexdigest(),
            "manual": [s.model_dump() for s in selections],
            "decisions": [{"id": i["id"], "decision": decision} for i in items],
        }
    )


def test_manual_numeric_and_exact_text_roundtrip_with_chart_and_formula_plan():
    data = source()
    raw = "📎 значение 1 350,25; остаток 50"
    start = raw.index("1 350")
    selections = [
        ManualMoneySelection(sheet="Тест", row=2, column=1),
        ManualMoneySelection(sheet="Тест", row=2, column=3, value=raw, start=start, end=start + 8),
    ]
    p = payload(data, selections)
    m = RuleBasedMasker()
    report = review_xlsx_in_memory(data, m)["money_review"]
    assert isinstance(report, dict)
    assert report["candidates"] == []
    impact = xlsx_money_export_impact(data, [], m, money_review=p)
    assert impact["status"] == "ready"
    masked, keys, _ = apply_xlsx_review_in_memory(data, [], m, money_review=p)
    w = load_workbook(BytesIO(masked))
    assert w["Тест"]["A2"].value.startswith("[AMOUNT_")
    assert w["Тест"]["C2"].value.startswith("📎 значение [AMOUNT_")
    assert w["Тест"]["C2"].value.endswith("; остаток 50")
    assert w["Тест"]["A3"].value == 100
    assert len(w["Тест"]._charts) == 1
    assert w["Тест"]["A4"].value != "=SUM(A2:A3)"
    restored = unmask_xlsx_in_memory(masked, {}, keys_yaml=keys.to_yaml())
    rw = load_workbook(BytesIO(restored))
    assert rw["Тест"]["A2"].value == 731942.17
    assert rw["Тест"]["A2"].data_type == "n"
    assert rw["Тест"]["A4"].value == "=SUM(A2:A3)"
    assert rw["Тест"]["C2"].value == raw
    assert len(rw["Тест"]._charts) == 1


@pytest.mark.parametrize("change", ["pending", "source", "address", "stale", "overlap"])
def test_manual_export_rejects_bad_decisions_atomically(change):
    data = source()
    s = ManualMoneySelection(sheet="Тест", row=2, column=1)
    p = payload(data, [s])
    if change == "pending":
        p.decisions[0].decision = "pending"
    if change == "source":
        p.source_sha256 = "0" * 64
    if change == "address":
        p.manual[0].row = 3
    if change == "stale":
        p.manual[0].value = "wrong"
    if change == "overlap":
        p.manual.append(s)
    with pytest.raises(ValueError, match=r".+"):
        apply_xlsx_review_in_memory(data, [], RuleBasedMasker(), money_review=p)


@pytest.mark.parametrize("kind", ["array", "dataTable"])
def test_manual_cannot_mask_formula_range_follower(kind):
    data = source()
    out = BytesIO()
    with ZipFile(BytesIO(data)) as z, ZipFile(out, "w", ZIP_DEFLATED) as target:
        for n in z.namelist():
            value = z.read(n)
            if n == "xl/worksheets/sheet1.xml":
                value = (
                    value.replace(b"<f>A2*0.2</f>", f'<f t="{kind}" ref="B2:B3">A2*0.2</f>'.encode())
                    .replace(b"<f>A3*0.2</f>", b"")
                    .replace(b'<c r="B3"><v></v></c>', b'<c r="B3"><v>20</v></c>')
                )
            target.writestr(n, value)
    data = out.getvalue()
    with pytest.raises(ValueError, match=r".+"):
        manual_money_candidate(data, load_workbook(BytesIO(data)), ManualMoneySelection(sheet="Тест", row=3, column=2))


async def test_manual_api_checks_analysis_selection_and_source_without_leaking_values():
    data = source()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        report = (
            await client.post(
                "/api/review-xlsx", files={"file": ("synthetic.xlsx", data)}, data={"selected_types": '["amount"]'}
            )
        ).json()
        form = {
            "selection": json.dumps({"sheet": "Тест", "row": 2, "column": 1}),
            "selected_types": '["amount"]',
            "analysis_id": report["analysis"]["id"],
        }
        ok = await client.post("/api/review-xlsx-money-selection", files={"file": ("synthetic.xlsx", data)}, data=form)
        assert ok.status_code == 200
        assert ok.json()["decision"] == "pending"
        assert ok.json()["source_type"] == "n"
        for field, value in [("analysis_id", "wrong"), ("selected_types", '["person"]')]:
            bad = await client.post(
                "/api/review-xlsx-money-selection",
                files={"file": ("synthetic.xlsx", data)},
                data={**form, field: value},
            )
            assert bad.status_code == 422
            assert "731942" not in bad.text


def test_manual_amount_clears_prepopulated_chart_cache_and_old_total():
    from pathlib import Path

    data = (Path(__file__).resolve().parents[2] / "front/e2e/fixtures/xlsx-money-cached-summary.xlsx").read_bytes()
    out = BytesIO()
    with ZipFile(BytesIO(data)) as z, ZipFile(out, "w", ZIP_DEFLATED) as target:
        for n in z.namelist():
            value = z.read(n)
            if n == "xl/worksheets/sheet1.xml":
                from xml.etree import ElementTree as ET

                root = fromstring(value)
                ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
                for node in root.findall(".//s:t", ns):
                    if node.text == "Сумма, руб.":
                        node.text = "Величина"
                for node in root.findall(".//s:c", ns):
                    if node.attrib.get("r") == "A2":
                        node.attrib.pop("s", None)
                value = ET.tostring(root, encoding="utf-8")
            target.writestr(n, value)
    data = out.getvalue()
    selection = ManualMoneySelection(sheet="Данные", row=2, column=1)
    m = RuleBasedMasker()
    report = review_xlsx_in_memory(data, m)["money_review"]
    assert isinstance(report, dict)
    w = load_workbook(BytesIO(data))
    manual = manual_money_candidate(data, w, selection)
    p = MoneyExportReview.model_validate(
        {
            "source_sha256": hashlib.sha256(data).hexdigest(),
            "manual": [selection.model_dump()],
            "decisions": [{"id": i["id"], "decision": "rejected"} for i in report["candidates"]]
            + [{"id": manual["id"], "decision": "accepted"}],
        }
    )
    result, keys, _ = apply_xlsx_review_in_memory(data, [], m, money_review=p)
    with ZipFile(BytesIO(result)) as z:
        assert all(b"731942.17" not in z.read(n) and b"732042.17" not in z.read(n) for n in z.namelist())
    restored = unmask_xlsx_in_memory(result, {}, keys_yaml=keys.to_yaml())
    with ZipFile(BytesIO(restored)) as z, ZipFile(BytesIO(data)) as original:
        assert z.read("xl/charts/chart1.xml") == original.read("xl/charts/chart1.xml")


@pytest.mark.parametrize(
    "selection",
    [
        ManualMoneySelection(sheet="Тест", row=2, column=1, value="731942.17", start=1, end=3),
        ManualMoneySelection(sheet="Тест", row=2, column=3, value="wrong", start=0, end=2),
        ManualMoneySelection(sheet="Тест", row=2, column=3, start=2, end=3),
        ManualMoneySelection(sheet="Тест", row=2, column=4, value="е\u0308 1,250", start=0, end=1),
        ManualMoneySelection(sheet="Тест", row=2, column=4, value="е\u0308 1,250", start=3, end=8),
    ],
)
def test_manual_rejects_partial_numeric_stale_unbound_grapheme_and_ambiguous_text(selection):
    data = source()
    with pytest.raises(ValueError, match=r".+"):
        manual_money_candidate(data, load_workbook(BytesIO(data)), selection)
