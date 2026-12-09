"""Synthetic Excel money review regressions; no money export is permitted."""

import hashlib
import json
from datetime import date
from io import BytesIO
from typing import Self
from zipfile import ZipFile

import pytest
from httpx2 import ASGITransport, AsyncClient
from openpyxl import Workbook

from src.main import app
from src.masking.mapping import parse_keys_yaml
from src.masking.rule_based import RuleBasedMasker
from src.masking.schemas import XlsxAssignment
from src.masking.xlsx_service import apply_xlsx_review_in_memory, review_xlsx_in_memory

etree = __import__("lxml.etree", fromlist=["etree"])

NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"


def book(rows, formats=None):
    wb = Workbook()
    ws = wb.active
    ws.title = "Смета"
    for row in rows:
        ws.append(row)
    for address, fmt in (formats or {}).items():
        ws[address].number_format = fmt
    out = BytesIO()
    wb.save(out)
    return out.getvalue()


def money(source):
    return review_xlsx_in_memory(source, RuleBasedMasker())["money_review"]


def indexed(source):
    return {item["cell"]: item for item in money(source)["candidates"]}


def test_exact_columns_roles_and_conflicting_date():
    source = book(
        [
            ["Артикул", "Цена, руб.", "Количество", "НДС, %", "НДС, руб.", "Итого, руб.", "Дата"],
            [1250, 1250, 4, 0.2, 250, 1500, 45000],
        ],
        {"D2": "0%", "G2": '#,##0 "₽"'},
    )
    items = indexed(source)
    assert set(items) == {"B2", "E2", "F2"}
    assert [
        (items[c]["role"], items[c]["currency"], items[c]["normalized_amount"], items[c]["decision"]) for c in items
    ] == [
        ("unit_price", "RUB", "1250", "pending"),
        ("vat_amount", "RUB", "250", "pending"),
        ("total", "RUB", "1500", "pending"),
    ]
    conflict = next(o for o in money(source)["observations"] if o["cell"] == "G2")
    assert conflict["kind"] == "conflict"
    assert "Дата" in conflict["warnings"][0]


def test_text_ranges_sign_kopecks_zero_and_currency_conflict():
    text = "Счёт № 1250; цена 1\u00a0250 руб.; возврат −1 250 руб. 75 коп.; аванс (500 руб.)"
    source = book([["Цена, руб."], [text], [0], ["$2,500.00"]])
    items = money(source)["candidates"]
    texts = [i for i in items if i["cell"] == "A2"]
    assert [i["text"] for i in texts] == ["1\u00a0250 руб.", "−1 250 руб. 75 коп.", "(500 руб.)"]
    assert [i["normalized_amount"] for i in texts] == ["1250", "-1250.75", "-500"]
    assert all(text[i["start"] : i["end"]] == i["text"] for i in texts)
    assert indexed(source)["A3"]["normalized_amount"] == "0"
    usd = indexed(source)["A4"]
    assert usd["currency"] == "USD"
    assert usd["warnings"]


@pytest.mark.parametrize(
    ("heading", "fmt", "expected", "display"),
    [
        ("Сумма, тыс. руб.", "General", "1250000000", None),
        ("Сумма", '0" тыс. руб."', "1250000000", None),
        ("Сумма, руб.", "#,##0,", "1250000", "1 250"),
        ("Сумма, тыс. руб.", "#,##0,", None, "1 250"),
        ("Сумма, тыс. руб.", "#,##0,,", None, "1"),
        ("Стоимость", '[DBNum1]0" руб."', None, None),
    ],
)
def test_units_and_display_scaling_are_separate(heading, fmt, expected, display):
    item = indexed(book([[heading], [1250000]], {"A2": fmt}))["A2"]
    assert item["source_value"] == "1250000"
    assert item["normalized_amount"] == expected
    if display is not None:
        assert item["display_value"] == display
    if expected is None:
        assert any("масштаб" in warning.casefold() for warning in item["warnings"])


@pytest.mark.parametrize(("fmt", "display"), [("[$₽-419]#,##0.00", "1 250,12"), ("[$₽-409]#,##0.00", "1,250.12")])
def test_exact_decimal_does_not_round_to_display_precision(fmt, display):
    item = indexed(book([["Цена"], [1250.1234]], {"A2": fmt}))["A2"]
    assert item["normalized_amount"] == "1250.1234"
    assert item["display_value"] == display
    assert item["role"] == "unit_price"


def test_unknown_currency_and_dates_are_not_guessed():
    source = book([["Цена", "Стоимость", "Дата", "НДС, %"], [12.5, 9, date(2026, 5, 12), 0.2]])
    items = indexed(source)
    assert set(items) == {"A2", "B2"}
    assert items["A2"]["currency"] is None
    assert items["B2"]["currency"] is None


def formula_book():
    source = book(
        [
            ["Сумма, руб."],
            ["=1+1"],
            ["=1+1"],
            ["=1+1"],
            ["=1+1"],
            ["=1+1"],
            ["='Архив'!A1"],
            ["='[other.xlsx]Sheet1'!A1"],
        ]
    )
    out = BytesIO()
    with ZipFile(BytesIO(source)) as src, ZipFile(out, "w") as dst:
        for entry in src.infolist():
            value = src.read(entry.filename)
            if entry.filename == "xl/worksheets/sheet1.xml":
                root = etree.fromstring(value)
                for coordinate, cache in [("A2", "2"), ("A3", "0"), ("A4", None), ("A5", "#DIV/0!"), ("A6", "2")]:
                    cell = root.find(f'.//{{{NS}}}c[@r="{coordinate}"]')
                    cell.find(f"{{{NS}}}v").text = cache
                    if coordinate == "A5":
                        cell.set("t", "e")
                    if coordinate in {"A2", "A6"}:
                        f = cell.find(f"{{{NS}}}f")
                        f.set("t", "shared")
                        f.set("si", "0")
                        if coordinate == "A2":
                            f.set("ref", "A2:A6")
                        else:
                            f.text = None
                value = etree.tostring(root)
            dst.writestr(entry, value)
    return out.getvalue()


def test_formula_cache_missing_zero_error_and_shared_followers():
    result = money(formula_book())
    assert not result["candidates"]
    items = {o["cell"]: o for o in result["observations"]}
    assert items["A2"]["kind"] == "formula"
    assert items["A2"]["cached_value"] == "2"
    assert items["A3"]["cache_status"] == "saved"
    assert items["A3"]["cached_value"] == "0"
    assert items["A4"]["cache_status"] == "missing"
    assert items["A5"]["cache_status"] == "error"
    assert items["A5"]["cached_value"] == "#DIV/0!"
    assert items["A6"]["formula_kind"] == "shared"
    assert any("внешн" in w for w in items["A8"]["warnings"])


def test_blocks_merged_headers_hidden_axes_and_row_labels():
    wb = Workbook()
    ws = wb.active
    ws.title = "Смета"
    for row in [
        ["Цена, руб.", "Количество", "Итого, руб."],
        [100, 4, 400],
        [],
        ["Артикул"],
        [1250],
        [],
        ["Итого", 900],
        [],
        ["Сумма, руб.", None],
        [100, 200],
    ]:
        ws.append(row)
    ws.merge_cells("A9:B9")
    ws.column_dimensions["B"].hidden = True
    ws.row_dimensions[2].hidden = True
    hidden = wb.create_sheet("Архив")
    hidden.sheet_state = "hidden"
    hidden.append(["Цена, руб."])
    hidden.append([100])
    out = BytesIO()
    wb.save(out)
    result = money(out.getvalue())
    items = {f"{i['sheet']}!{i['cell']}": i for i in result["candidates"]}
    assert set(items) == {"Смета!A2", "Смета!C2", "Смета!B7", "Архив!A2"}
    assert items["Смета!C2"]["column"] == 3
    assert items["Смета!B7"]["role"] == "total"
    assert items["Архив!A2"]["hidden"]
    assert items["Смета!A2"]["hidden"]
    assert any(o["kind"] == "ambiguous_header" for o in result["observations"])
    assert len(result["coverage"]) == 2


def parts(data):
    with ZipFile(BytesIO(data)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def test_money_decisions_cannot_reach_masks_or_yaml_even_directly(monkeypatch):
    from datetime import UTC, datetime, timezone
    from types import SimpleNamespace

    from openpyxl.writer import excel

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None) -> Self:
            value = cls(2026, 1, 1, tzinfo=UTC)
            return value.astimezone(tz) if tz else value.replace(tzinfo=None)

    monkeypatch.setattr(excel, "datetime", SimpleNamespace(datetime=FixedDateTime, timezone=timezone))
    source = book([["ФИО", "Цена, руб."], ["Иванов Иван Иванович", 1250]])
    digest = hashlib.sha256(source).hexdigest()
    masker = RuleBasedMasker()
    legacy = review_xlsx_in_memory(source, masker)["proposals"]
    assert isinstance(legacy, list)
    decisions = [{"id": p["id"], "decision": "accepted"} for p in legacy]
    before, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker)
    result = money(source)
    item = result["candidates"][0]
    for choice in ["accepted", "rejected"]:
        item["decision"] = choice
        after, after_keys, _ = apply_xlsx_review_in_memory(source, decisions, masker)
        assert parts(after) == parts(before)
        assert parse_keys_yaml(after_keys.to_yaml()) == parse_keys_yaml(keys.to_yaml())
    with pytest.raises(ValueError, match="Invalid XLSX"):
        apply_xlsx_review_in_memory(source, [*decisions, {"id": item["id"], "decision": "accepted"}], masker)
    with pytest.raises(ValueError, match="Invalid XLSX"):
        apply_xlsx_review_in_memory(
            source, decisions, masker, [XlsxAssignment(sheet="Смета", axis="column", index=2, label="amount")]
        )
    assert hashlib.sha256(source).hexdigest() == digest


async def test_http_money_assignment_is_rejected_without_download():
    source = book([["Цена, руб."], [1250]])

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/apply-xlsx-review",
            files={"file": ("synthetic.xlsx", source)},
            data={
                "decisions": "[]",
                "assignments": json.dumps([{"sheet": "Смета", "axis": "column", "index": 1, "label": "amount"}]),
            },
        )
    assert response.status_code == 422
    assert "application/json" in response.headers["content-type"]


def test_merged_header_does_not_poison_a_later_unmerged_block():
    wb = Workbook()
    ws = wb.active
    ws.append(["Сумма, руб.", None])
    ws.merge_cells("A1:B1")
    ws.append([123, 456])
    ws.append(["Цена, руб.", "Количество"])
    ws.append([1250, 4])
    out = BytesIO()
    wb.save(out)
    assert set(indexed(out.getvalue())) == {"A4"}


def test_unambiguous_multiline_headers_and_blank_column_breaks():
    source = book(
        [["Цена", None, "Итого"], ["руб.", None, "USD"], [1250, None, 1500], [None, None, 1700], [999, None, 1800]]
    )
    items = indexed(source)
    assert set(items) == {"A3", "C3", "C4", "C5"}
    assert items["A3"]["currency"] == "RUB"
    assert items["C3"]["currency"] == "USD"
    assert items["C3"]["role"] == "total"


def test_unknown_locale_and_ambiguous_text_have_no_normalized_amount():
    result = money(book([["Цена, руб."], [1250], ["Цена 1,250 руб."]], {"A2": "[$₽-9999]0.00"}))
    assert len(result["candidates"]) == 2
    for item in result["candidates"]:
        assert item["normalized_amount"] is None
        assert any("Масштаб не проверен" in w for w in item["warnings"])


def test_formula_explicit_hidden_reference_is_reported_without_evaluation():
    wb = Workbook()
    ws = wb.active
    ws.append(["Сумма, руб."])
    ws.append(["='Архив'!A1"])
    hidden = wb.create_sheet("Архив")
    hidden.sheet_state = "hidden"
    hidden["A1"] = 1250
    out = BytesIO()
    wb.save(out)
    result = money(out.getvalue())
    assert not result["candidates"]
    item = result["observations"][0]
    assert item["kind"] == "formula"
    assert item["cache_status"] == "missing"
    assert item["warnings"] == ["Явная ссылка на скрытый лист."]


def test_same_amount_has_source_sheet_cell_and_fragment_identity():
    wb = Workbook()
    for sheet in [wb.active, wb.create_sheet("Другой")]:
        sheet["A1"] = "Цена 10 руб.; цена 10 руб."
    out = BytesIO()
    wb.save(out)
    result = money(out.getvalue())
    items = result["candidates"]
    assert len(items) == 4
    assert len({i["id"] for i in items}) == 4
    assert result["source_sha256"] == hashlib.sha256(out.getvalue()).hexdigest()
    assert [(i["start"], i["end"]) for i in items] == [(5, 12), (19, 26), (5, 12), (19, 26)]


async def test_http_money_decision_cannot_impersonate_an_export_decision():
    source = book([["ФИО", "Цена, руб."], ["Иванов Иван Иванович", 1250]])
    proposals = review_xlsx_in_memory(source, RuleBasedMasker())["proposals"]
    assert isinstance(proposals, list)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/apply-xlsx-review",
            files={"file": ("synthetic.xlsx", source)},
            data={"decisions": json.dumps([{"id": proposals[0]["id"], "label": "amount", "decision": "accepted"}])},
        )
    assert response.status_code == 422
    assert "application/json" in response.headers["content-type"]


def test_original_export_matches_pre_feature_golden_after_money_review_in_two_books(monkeypatch):
    from datetime import UTC, datetime, timezone
    from pathlib import Path
    from types import SimpleNamespace

    from openpyxl.writer import excel

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None) -> Self:
            value = cls(2026, 1, 1, tzinfo=UTC)
            return value.astimezone(tz) if tz else value.replace(tzinfo=None)

    monkeypatch.setattr(excel, "datetime", SimpleNamespace(datetime=FixedDateTime, timezone=timezone))
    root = Path(__file__).resolve().parents[2]
    source = (root / "front/e2e/fixtures/xlsx-money.xlsx").read_bytes()
    digest = hashlib.sha256(source).hexdigest()
    masker = RuleBasedMasker()
    review = review_xlsx_in_memory(source, masker)
    assert isinstance(review["proposals"], list)
    decisions = [{"id": p["id"], "decision": "accepted"} for p in review["proposals"]]
    golden_yaml = (Path(__file__).parent / "fixtures/xlsx-money-legacy.yaml").read_bytes()
    golden_parts = json.loads((Path(__file__).parent / "fixtures/xlsx-money-legacy-parts.json").read_text())
    # Analysis and local money choices from the same and a different book must
    # not contaminate the legacy mask numbering, values or package contents.
    for other in [source, book([["Цена, USD"], [999]])]:
        data = money(other)
        for item in data["candidates"]:
            item["decision"] = "accepted"
        exported, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker)
        assert parse_keys_yaml(keys.to_yaml()) == parse_keys_yaml(golden_yaml.decode())
        assert "# core-properties-recovery-v1 " in keys.to_yaml()
        assert {
            n: hashlib.sha256(content).hexdigest() for n, content in parts(exported).items() if n != "docProps/core.xml"
        } == {n: digest for n, digest in golden_parts.items() if n != "docProps/core.xml"}
        assert b"[DOC_AUTHOR]" in parts(exported)["docProps/core.xml"]
        assert hashlib.sha256(source).hexdigest() == digest


def test_total_row_label_does_not_become_a_header_for_following_values():
    source = book([["К оплате", 100], [999, 123]])
    items = indexed(source)
    assert set(items) == {"B1"}
    assert items["B1"]["role"] == "total"


def test_unknown_nonmonetary_format_is_reported_as_unchecked_not_as_money():
    result = money(book([[1250]], {"A1": "[DBNum1]0"}))
    assert not result["candidates"]
    assert result["observations"][0]["kind"] == "unsupported_format"
    assert result["observations"][0]["cell"] == "A1"


def test_numeric_lexeme_is_read_from_source_xml_without_a_float_round_trip():
    source = book([["Цена, руб."], [1250.12]], {"A2": '0.00" руб."'})
    exact = "1250.12345678901234567"
    out = BytesIO()
    with ZipFile(BytesIO(source)) as src, ZipFile(out, "w") as dst:
        for entry in src.infolist():
            value = src.read(entry.filename)
            if entry.filename == "xl/worksheets/sheet1.xml":
                root = etree.fromstring(value)
                root.find(f'.//{{{NS}}}c[@r="A2"]/{{{NS}}}v').text = exact
                value = etree.tostring(root)
            dst.writestr(entry, value)
    item = indexed(out.getvalue())["A2"]
    assert item["source_value"] == exact
    assert item["normalized_amount"] == exact
    assert item["display_value"] == "1250,12"


def test_a_single_comma_does_not_establish_a_localized_decimal_format():
    item = indexed(book([["Цена, руб."], [1250]], {"A2": "0,00"}))["A2"]
    assert item["normalized_amount"] is None
    assert item["locale"] is None
    assert any("Масштаб не проверен" in w for w in item["warnings"])


def test_text_money_uses_excel_roles_and_keeps_vat_rate_outside_ranges():
    source = book([["Цена 100 руб.; НДС 20% 20 руб."], ["Аванс 10 руб."]])
    items = money(source)["candidates"]
    assert [(i["cell"], i["text"], i["role"]) for i in items] == [
        ("A1", "100 руб.", "unit_price"),
        ("A1", "20 руб.", "vat_amount"),
        ("A2", "10 руб.", "other"),
    ]


def test_display_rounding_does_not_change_the_stored_decimal():
    item = indexed(book([["Цена, USD"], [1250.125]], {"A2": "[$USD-409]#,##0.00"}))["A2"]
    assert item["display_value"] == "1,250.13"
    assert item["source_value"] == "1250.125"
    assert item["normalized_amount"] == "1250.125"


def _formula_range_book(kind: str) -> bytes:
    source = book([["Артикул", "Цена, руб."], [1, 1250], [2, 2500]])
    out = BytesIO()
    with ZipFile(BytesIO(source)) as src, ZipFile(out, "w") as dst:
        for entry in src.infolist():
            value = src.read(entry.filename)
            if entry.filename == "xl/worksheets/sheet1.xml":
                root = etree.fromstring(value)
                anchor = root.find(f'.//{{{NS}}}c[@r="B2"]')
                formula = etree.Element(f"{{{NS}}}f", t=kind, ref="B2:B3")
                if kind == "array":
                    formula.text = "ROW(A1:A2)*1250"
                else:
                    formula.set("r1", "A1")
                anchor.insert(0, formula)
                # B3 deliberately has only its saved number, no <f> element.
                follower = root.find(f'.//{{{NS}}}c[@r="B3"]')
                assert follower.find(f"{{{NS}}}f") is None
                value = etree.tostring(root)
            dst.writestr(entry, value)
    return out.getvalue()


def _assert_formula_range_excludes_cached_price(kind: str) -> None:
    source = _formula_range_book(kind)
    result = money(source)
    assert not result["candidates"]
    observations = {item["cell"]: item for item in result["observations"]}
    assert set(observations) == {"B2", "B3"}
    for cell, cache in [("B2", "1250"), ("B3", "2500")]:
        item = observations[cell]
        assert item["kind"] == "formula"
        assert item["formula_kind"] == kind
        assert item["formula_ref"] == "B2:B3"
        assert item["cache_status"] == "saved"
        assert item["cached_value"] == cache
        assert item["role"] == "unit_price"
        assert item["currency"] == "RUB"
        assert "decision" not in item
    assert hashlib.sha256(source).hexdigest() == result["source_sha256"]


def test_array_formula_ref_marks_b3_cache_as_calculated_not_confirmable_price():
    _assert_formula_range_excludes_cached_price("array")


def test_data_table_formula_ref_marks_b3_cache_as_calculated_not_confirmable_price():
    _assert_formula_range_excludes_cached_price("dataTable")
