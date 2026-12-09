"""Synthetic full-cycle money dependencies, caches, chart preservation and recovery."""

import datetime as dt
import hashlib
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from zipfile import ZipFile

import pytest
from httpx2 import ASGITransport, AsyncClient
from openpyxl import Workbook, load_workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.worksheet.formula import ArrayFormula, DataTableFormula

from src.main import app
from src.masking.core_metadata import CoreMetadataError
from src.masking.mapping import placeholders_from_document, validate_keys_yaml
from src.masking.rule_based import RuleBasedMasker
from src.masking.xlsx_money_export import MoneyExportReview
from src.masking.xlsx_money_package import MoneyPackage, MoneyRecoveryError, MoneySafetyError
from src.masking.xlsx_service import (
    apply_xlsx_review_in_memory,
    review_xlsx_in_memory,
    unmask_xlsx_in_memory,
    xlsx_money_export_impact,
)

etree = __import__("lxml.etree", fromlist=["etree"])
S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
C = "http://schemas.openxmlformats.org/drawingml/2006/chart"


def archive_parts(source):
    with ZipFile(BytesIO(source)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def replace_parts(source, replacements):
    output = BytesIO()
    with ZipFile(BytesIO(source)) as original, ZipFile(output, "w") as archive:
        for info in original.infolist():
            archive.writestr(info, replacements.get(info.filename, original.read(info)))
        for name in replacements.keys() - set(original.namelist()):
            archive.writestr(name, replacements[name])
    return output.getvalue()


def summary_book():
    workbook = Workbook()
    data = workbook.active
    data.title = "Данные"
    data.append(["Сумма, руб.", "НДС, руб.", "НДС, %"])
    data.append([731942.17, "=ROUND(A2*C2,2)", 0.2])
    data.append([100, "=ROUND(A3*C3,2)", 0.2])
    data["A2"].number_format = '#,##0.00 "₽"'
    data["C2"].number_format = "0%"
    data["C3"].number_format = "0%"
    summary = workbook.create_sheet("Сводка")
    summary.append(["Организация", "Сумма, руб."])
    summary.append(["Закрытая группа", "=ROUND(SUM('Данные'!A2:A2),2)"])
    summary.append(["Открытая группа", "=ROUND(SUM('Данные'!A3:A3),2)"])
    summary.append(["ИТОГО", "=SUM(B2:B3)"])
    independent = workbook.create_sheet("Независимые")
    independent.append(["Категория", "Количество"])
    independent.append(["А", 3])
    independent.append(["Б", 7])
    independent["B4"] = "=SUM(B2:B3)"
    for sheet in [summary, independent]:
        chart = BarChart()
        chart.title = "Исходные данные"
        chart.add_data(Reference(sheet, min_col=2, min_row=1, max_row=3), titles_from_data=True)
        chart.set_categories(Reference(sheet, min_col=1, min_row=2, max_row=3))
        sheet.add_chart(chart, "D2")
    output = BytesIO()
    workbook.save(output)
    source = output.getvalue()
    package = MoneyPackage(source)
    replacements = {}
    for sheet, address, value in [
        ("Данные", "B2", "146388.43"),
        ("Данные", "B3", "20"),
        ("Сводка", "B2", "731942.17"),
        ("Сводка", "B3", "100"),
        ("Сводка", "B4", "732042.17"),
    ]:
        cell = package.cells[(sheet, address)]
        cache = cell.find(f"{{{S}}}v")
        if cache is None:
            cache = etree.SubElement(cell, f"{{{S}}}v")
        cache.text = value
        replacements[package.sheets[sheet]] = etree.tostring(package.root(package.sheets[sheet]))
    for origin, kind, target, external in package.relations:
        if kind != "chart" or external:
            continue
        root = package.root(target)
        numeric = root.find(f".//{{{C}}}val/{{{C}}}numRef")
        formula = numeric.findtext(f"{{{C}}}f")
        cache = etree.SubElement(numeric, f"{{{C}}}numCache")
        etree.SubElement(cache, f"{{{C}}}formatCode").text = "0.00"
        etree.SubElement(cache, f"{{{C}}}ptCount", val="2")
        values = ["731942.17", "100"] if "Сводка" in formula else ["3", "7"]
        for index, value in enumerate(values):
            etree.SubElement(etree.SubElement(cache, f"{{{C}}}pt", idx=str(index)), f"{{{C}}}v").text = value
        replacements[target] = etree.tostring(root)
    return replace_parts(source, replacements)


def simple_book():
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Примеры"
    for row in [
        ["Примечание", "Цена, руб."],
        ["Число", 1250],
        ["Отрицательное", -1250.75],
        ["Ноль", 0],
        ["одна тысяча двести пятьдесят рублей", None],
        ["📎 Цена 100 руб.; договор № 1250; аванс 250 руб.", None],
        ["Дата 12.05.2026; НДС 20%; договор № 1250", None],
        ["Независимый дубль", 1250],
    ]:
        sheet.append(row)
    sheet["B3"].number_format = ";;;"
    other = workbook.create_sheet("Повтор")
    other.append(["Цена, руб."])
    other.append([1250])
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def review_choices(source, chosen):
    masker = RuleBasedMasker()
    report = review_xlsx_in_memory(source, masker)
    money = report["money_review"]
    assert isinstance(money, dict)
    proposals = report["proposals"]
    assert isinstance(proposals, list)
    payload = MoneyExportReview.model_validate(
        {
            "source_sha256": money["source_sha256"],
            "decisions": [
                {"id": item["id"], "decision": "accepted" if (item["sheet"], item["cell"]) in chosen else "rejected"}
                for item in money["candidates"]
            ],
        }
    )
    return masker, [{"id": item["id"], "decision": "rejected"} for item in proposals], payload


def restore(source, keys):
    return unmask_xlsx_in_memory(source, placeholders_from_document(validate_keys_yaml(keys)), keys_yaml=keys)


def assert_restored(before, after):
    original, restored = load_workbook(BytesIO(before)), load_workbook(BytesIO(after))
    assert original.sheetnames == restored.sheetnames
    for sheet in original:
        target = restored[sheet.title]
        assert sheet.sheet_state == target.sheet_state
        assert len(sheet._charts) == len(target._charts)
        for row in sheet:
            for cell in row:
                result = target[cell.coordinate]
                assert (cell.value, cell.data_type, cell.number_format) == (
                    result.value,
                    result.data_type,
                    result.number_format,
                )
                assert cell._style == result._style
    left, right = archive_parts(before), archive_parts(after)
    package = MoneyPackage(before)
    chart_parts = {part for _origin, kind, part, external in package.relations if kind == "chart" and not external}
    for part in chart_parts:
        assert left[part] == right[part]
    for part in left:
        if part.endswith(".rels"):
            assert left[part] == right[part]


def test_secret_cannot_be_recovered_from_old_total_vat_or_chart_cache():
    source = summary_book()
    original_hash = hashlib.sha256(source).hexdigest()
    masker, decisions, payload = review_choices(source, {("Данные", "A2")})
    impact = xlsx_money_export_impact(source, decisions, masker, money_review=payload)
    assert impact["status"] == "ready"
    result, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker, money_review=payload)
    workbook = load_workbook(BytesIO(result), data_only=True)
    assert workbook["Данные"]["A2"].value == "[AMOUNT_1]"
    assert workbook["Данные"]["A3"].value == 100
    assert workbook["Данные"]["B2"].value == "[Скрытый расчёт]"
    assert workbook["Данные"]["B3"].value == 20
    assert workbook["Сводка"]["B2"].value == "[Нет открытых сумм]"
    assert workbook["Сводка"]["B4"].value == 100
    parts = archive_parts(result)
    for value in [b"731942.17", b"732042.17", b"146388.43"]:
        assert not any(value in data for data in parts.values())
    before_charts = {
        part for _origin, kind, part, external in MoneyPackage(source).relations if kind == "chart" and not external
    }
    after_charts = {
        part for _origin, kind, part, external in MoneyPackage(result).relations if kind == "chart" and not external
    }
    assert before_charts == after_charts
    changed = [part for part in before_charts if archive_parts(source)[part] != parts[part]]
    assert len(changed) == 1
    chart = etree.fromstring(parts[changed[0]])
    assert chart.find(f".//{{{C}}}numCache") is None
    assert chart.find(f".//{{{C}}}strCache") is None
    assert [node.text for node in chart.findall(f".//{{{C}}}numLit/{{{C}}}pt/{{{C}}}v")] == ["100.00"]
    assert "Итоги по открытым суммам" in "".join(chart.itertext())
    assert_restored(source, restore(result, keys.to_yaml()))
    assert hashlib.sha256(source).hexdigest() == original_hash


def test_100_records_keep_summary_chart_and_restore_original_structures():
    source = (Path(__file__).parents[2] / "front/e2e/fixtures/xlsx-money-summary.xlsx").read_bytes()
    chosen = {(sheet, cell) for sheet in ["РОСХИМ", "РХИТ", "КУЧУКСУЛЬФАТ"] for cell in ["J7", "M7"]}
    masker, decisions, payload = review_choices(source, chosen)
    impact = xlsx_money_export_impact(source, decisions, masker, money_review=payload)
    assert impact["status"] == "ready"
    assert isinstance(impact["charts"], list)
    assert len(impact["charts"]) == 1
    assert impact["copies"]
    result, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker, money_review=payload)
    workbook = load_workbook(BytesIO(result))
    assert len(workbook["Сводка"]._charts) == 1
    assert sum(sheet.max_row - 6 for sheet in workbook if sheet.title != "Сводка") == 100
    for sheet in ["РОСХИМ", "РХИТ", "КУЧУКСУЛЬФАТ"]:
        assert workbook[sheet]["J7"].value.startswith("[AMOUNT_")
        assert "[AMOUNT_" in workbook[sheet]["M7"].value
        assert workbook[sheet]["L7"].value == "[Скрытый расчёт]"
        assert workbook[sheet]["L8"].data_type == "f"
    assert_restored(source, restore(result, keys.to_yaml()))


def test_all_rejected_money_preserves_legacy_export_and_yaml(monkeypatch):
    # Compare identical inputs at the same clock instant, regardless of runner load.
    from openpyxl.writer import excel

    instant = dt.datetime(2026, 1, 1, tzinfo=dt.UTC)
    clock = SimpleNamespace(datetime=SimpleNamespace(now=lambda **_: instant), timezone=dt.timezone)
    monkeypatch.setattr(excel, "datetime", clock)
    source = summary_book()
    masker, decisions, payload = review_choices(source, set())
    baseline, old_keys, _ = apply_xlsx_review_in_memory(source, decisions, masker)
    result, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker, money_review=payload)
    assert validate_keys_yaml(keys.to_yaml()) == validate_keys_yaml(old_keys.to_yaml())
    assert archive_parts(result) == archive_parts(baseline)
    assert "Суммы:" not in keys.to_yaml()


def test_simple_numeric_negative_zero_spelled_and_independent_text_ranges():
    source = simple_book()
    chosen = {("Примеры", cell) for cell in ["B2", "B3", "B4", "A5", "A6"]}
    masker, decisions, payload = review_choices(source, chosen)
    report = review_xlsx_in_memory(source, masker)["money_review"]
    assert isinstance(report, dict)
    for item in report["candidates"]:
        if item["cell"] == "A6" and item["text"].startswith("250"):
            next(choice for choice in payload.decisions if choice.id == item["id"]).decision = "rejected"
    result, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker, money_review=payload)
    workbook = load_workbook(BytesIO(result))
    for coordinate in ["B2", "B3", "B4", "A5"]:
        assert "[AMOUNT_" in workbook["Примеры"][coordinate].value
    assert workbook["Примеры"]["B3"].number_format == "@"
    assert "250 руб." in workbook["Примеры"]["A6"].value
    assert "договор № 1250" in workbook["Примеры"]["A6"].value
    assert workbook["Примеры"]["B8"].value == 1250
    assert workbook["Повтор"]["A2"].value == 1250
    assert workbook["Примеры"]["A7"].value == "Дата 12.05.2026; НДС 20%; договор № 1250"
    assert_restored(source, restore(result, keys.to_yaml()))


def test_rich_text_fragments_preserve_unmasked_runs_and_roundtrip():
    workbook = Workbook()
    sheet = workbook.active
    sheet["A1"] = "Цена 1 250 руб.; договор № 1250; ещё 100 руб."
    output = BytesIO()
    workbook.save(output)
    source = output.getvalue()
    package = MoneyPackage(source)
    cell = package.cells[(sheet.title, "A1")]
    for child in list(cell):
        cell.remove(child)
    body = etree.SubElement(cell, f"{{{S}}}is")
    for text, bold in [("Цена 1 ", True), ("250 руб.; договор № 1250; ещё 100 руб.", False)]:
        run = etree.SubElement(body, f"{{{S}}}r")
        if bold:
            etree.SubElement(etree.SubElement(run, f"{{{S}}}rPr"), f"{{{S}}}b")
        etree.SubElement(run, f"{{{S}}}t").text = text
    source = replace_parts(
        source, {package.sheets[sheet.title]: etree.tostring(package.root(package.sheets[sheet.title]))}
    )
    masker, decisions, payload = review_choices(source, {(sheet.title, "A1")})
    # Keep the second price deliberately visible.
    payload.decisions[1].decision = "rejected"
    result, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker, money_review=payload)
    masked = MoneyPackage(result)
    assert masked.value((sheet.title, "A1")) == "Цена [AMOUNT_1]; договор № 1250; ещё 100 руб."
    assert masked.cells[(sheet.title, "A1")].find(f".//{{{S}}}rPr/{{{S}}}b") is not None
    assert_restored(source, restore(result, keys.to_yaml()))


@pytest.mark.parametrize("kind", ["pivotCacheDefinition", "oleObject", "vbaProject"])
def test_embedded_or_cached_objects_block_export_without_partial_files(kind):
    source = summary_book()
    package = MoneyPackage(source)
    relpart = str(Path(package.main).parent / "_rels" / (Path(package.main).name + ".rels"))
    root = etree.fromstring(package.parts[relpart])
    target = "private-cache.xml" if kind == "pivotCacheDefinition" else "private-object.bin"
    etree.SubElement(
        root,
        "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship",
        Id="rIdUnsafeSynthetic",
        Type=f"http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}",
        Target=target,
    )
    source = replace_parts(
        source,
        {relpart: etree.tostring(root), str(Path(package.main).parent / target): b"<synthetic>731942.17</synthetic>"},
    )
    masker, decisions, payload = review_choices(source, {("Данные", "A2")})
    report = xlsx_money_export_impact(source, decisions, masker, money_review=payload)
    assert report["status"] == "blocked"
    blockers = report["blockers"]
    assert isinstance(blockers, list)
    assert any(kind in item["reason"] for item in blockers)
    with pytest.raises(MoneySafetyError):
        apply_xlsx_review_in_memory(source, decisions, masker, money_review=payload)


@pytest.mark.parametrize("kind", ["array", "dataTable", "unsupported", "external", "shared_follower"])
def test_unsupported_affected_dependency_is_reported_and_cannot_export(kind):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Смета"
    sheet.append(["Цена, руб.", "Расчёт"])
    sheet.append([1250, None])
    sheet.append([100, 55])
    if kind == "array":
        sheet["B2"] = ArrayFormula(ref="B2:B3", text="=A2:A3")
    elif kind == "dataTable":
        sheet["B2"] = DataTableFormula(ref="B2:B3", r1="A2")
    elif kind == "unsupported":
        sheet["B2"] = "=IF(A2>0,A2,0)"
    elif kind == "external":
        sheet["B2"] = "=SUM('[Other.xlsx]Sheet1'!A2)"
    else:
        sheet["B2"] = "=A2"
        sheet["B3"] = "=A3"
    output = BytesIO()
    workbook.save(output)
    source = output.getvalue()
    if kind == "shared_follower":
        package = MoneyPackage(source)
        first = package.cells[("Смета", "B2")].find(f"{{{S}}}f")
        first.attrib.update({"t": "shared", "si": "0", "ref": "B2:B3"})
        follower = package.cells[("Смета", "B3")].find(f"{{{S}}}f")
        follower.attrib.update({"t": "shared", "si": "0"})
        follower.text = None
        source = replace_parts(source, {package.sheets["Смета"]: etree.tostring(package.root(package.sheets["Смета"]))})
    target = "A3" if kind == "shared_follower" else "A2"
    masker, decisions, payload = review_choices(source, {("Смета", target)})
    report = xlsx_money_export_impact(source, decisions, masker, money_review=payload)
    assert report["status"] == "blocked"
    assert report["blockers"]
    with pytest.raises(MoneySafetyError):
        apply_xlsx_review_in_memory(source, decisions, masker, money_review=payload)


async def test_foreign_yaml_and_stripped_recovery_metadata_are_rejected():
    source = summary_book()
    masker, decisions, payload = review_choices(source, {("Данные", "A2")})
    result, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker, money_review=payload)
    stripped = "\n".join(
        line for line in keys.to_yaml().splitlines() if not line.startswith("# xlsx-money-recovery-v1 ")
    )
    with pytest.raises((MoneyRecoveryError, CoreMetadataError)):
        restore(result, stripped)
    different, other_keys, _ = apply_xlsx_review_in_memory(
        source,
        decisions,
        masker,
        money_review=payload.model_copy(
            update={"decisions": [item.model_copy(update={"decision": "accepted"}) for item in payload.decisions]}
        ),
    )
    assert different != result
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/unmask-file", files={"file": ("synthetic.xlsx", result)}, data={"keys": other_keys.to_yaml()}
        )
    assert response.status_code == 422
    assert "Ключи не соответствуют" in response.json()["detail"]


def test_opaque_formula_with_old_total_is_not_proven_independent_by_missing_refs():
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Смета"
    sheet.append(["Сумма, руб.", "Расчёт"])
    sheet.append([731942.17, "=IF(TRUE,732042.17,0)"])
    sheet.append([100, None])
    output = BytesIO()
    workbook.save(output)
    source = output.getvalue()
    masker, decisions, payload = review_choices(source, {("Смета", "A2")})
    impact = xlsx_money_export_impact(source, decisions, masker, money_review=payload)
    assert impact["status"] == "blocked"
    blockers = impact["blockers"]
    assert isinstance(blockers, list)
    assert any(item["location"] == "Смета!B2" and "константу" in item["reason"] for item in blockers)
    with pytest.raises(MoneySafetyError):
        apply_xlsx_review_in_memory(source, decisions, masker, money_review=payload)


@pytest.mark.parametrize("metadata", ["invalid!", "", "eJw=", "e30="])
def test_corrupt_monetary_recovery_cannot_return_partial_workbook(metadata):
    source = simple_book()
    masker, decisions, payload = review_choices(source, {("Примеры", "B2")})
    masked, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker, money_review=payload)
    yaml = "\n".join(line for line in keys.to_yaml().splitlines() if not line.startswith("# xlsx-money-recovery-v1 "))
    yaml += "\n# xlsx-money-recovery-v1 " + metadata + "\n"
    with pytest.raises((MoneyRecoveryError, CoreMetadataError)):
        restore(masked, yaml)
