"""Synthetic macro removal, raw-part preservation and formula-input refusal."""

import io
import uuid
import zipfile

import pytest
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font

from src.masking.xlsm_input import normalize_xlsm_to_xlsx
from src.office.docx import OfficeContentError
from src.office.xlsx import confirm, inspect, review


def workbook_bytes(*, formula="=B2*2"):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Учебный лист"
    sheet.append(["ФИО", "Цена, руб.", "Расчёт"])
    sheet.append(["Иван Петров", 1234567.89, formula])
    sheet["A2"].font = Font(bold=True, color="FF0000")
    sheet.column_dimensions["A"].width = 28
    workbook.create_sheet("Скрытый").sheet_state = "hidden"
    workbook.properties.creator = "Учебный автор"
    workbook.properties.lastModifiedBy = "Учебный редактор"
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def xlsm(source):
    output = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source)) as archive, zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as result:
        for name in archive.namelist():
            value = archive.read(name)
            if name == "[Content_Types].xml":
                value = value.replace(
                    b"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
                    b"application/vnd.ms-excel.sheet.macroEnabled.main+xml",
                )
                value = value.replace(
                    b"</Types>",
                    b'<Override PartName="/xl/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>',
                )
            if name == "xl/_rels/workbook.xml.rels":
                value = value.replace(
                    b"</Relationships>",
                    b'<Relationship Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin" Id="rVba"/></Relationships>',
                )
            result.writestr(name, value)
        result.writestr("xl/vbaProject.bin", b"SYNTHETIC_NONEXECUTABLE_MACRO_CANARY")
    return output.getvalue()


def test_macro_import_before_library_and_surgical_person_mask():
    raw = xlsm(workbook_bytes())
    normalized = normalize_xlsm_to_xlsx(raw, 25 * 1024**2)
    with zipfile.ZipFile(io.BytesIO(normalized)) as archive:
        assert not any("vba" in name.lower() for name in archive.namelist())
        assert not any(b"vbaProject" in archive.read(name) for name in archive.namelist())
    payload = review(normalized, ["person"])
    assert payload["proposals"]
    decisions = [dict(item, accepted=True) for item in payload["proposals"]]
    result, mapping, binding = confirm(normalized, decisions, ["person"], allow_no_matches=False)
    book = load_workbook(io.BytesIO(result))
    assert book["Учебный лист"]["A2"].value != "Иван Петров"
    assert book["Учебный лист"]["B2"].value == 1234567.89
    assert book["Учебный лист"]["C2"].value == "=B2*2"
    assert book["Учебный лист"]["A2"].font.bold
    assert book["Учебный лист"].column_dimensions["A"].width == 28
    assert book["Скрытый"].sheet_state == "hidden"
    assert book.properties.creator != "Учебный автор"
    with zipfile.ZipFile(io.BytesIO(normalized)) as before, zipfile.ZipFile(io.BytesIO(result)) as after:
        for name in ["xl/styles.xml", "xl/worksheets/sheet2.xml", "xl/theme/theme1.xml"]:
            assert before.read(name) == after.read(name)
    assert "Иван Петров" in mapping
    assert binding["converter"] == "xlsx-raw-v1"


@pytest.mark.parametrize(
    "formula",
    ["=MYSTERY(B2)", '=INDIRECT("B2")', '=WEBSERVICE("https://example.invalid")', "=Sheet99!B2", "=SUM(Table1[Цена])"],
)
def test_unknown_dynamic_external_or_structured_formulas_refused(formula):
    with pytest.raises(OfficeContentError, match="unsupported_formula"):
        inspect(workbook_bytes(formula=formula))


def test_accepted_price_used_by_formula_refused_before_any_output():
    source = workbook_bytes()
    payload = review(source, ["amount"])
    assert any(item["cell"] == "B2" for item in payload["proposals"])
    with pytest.raises(OfficeContentError, match="formula_target"):
        confirm(
            source, [dict(item, accepted=True) for item in payload["proposals"]], ["amount"], allow_no_matches=False
        )


def test_rejected_price_is_not_changed_or_put_in_keys():
    source = workbook_bytes()
    payload = review(source, ["amount"])
    result, keys, _ = confirm(
        source, [dict(item, accepted=False) for item in payload["proposals"]], ["amount"], allow_no_matches=False
    )
    assert load_workbook(io.BytesIO(result))["Учебный лист"]["B2"].value == 1234567.89
    assert "1234567" not in keys


def manual_source(text="CUSTOM_CANARY"):
    workbook = Workbook()
    workbook.active["A1"] = text
    output = io.BytesIO()
    workbook.save(output)
    source = output.getvalue()
    payload = review(source, ["organization"])
    assert not payload["proposals"]
    block = next(block for block in payload["blocks"] if block["category"] == "cell")
    decision = dict(
        block,
        id=f"manual-{uuid.uuid4()}",
        label="organization",
        start=0,
        end=len(text),
        text=text,
        accepted=True,
        review_kind="manual",
    )
    return source, decision


def test_manual_cell_is_source_bound_and_can_be_rejected():
    source, decision = manual_source()
    result, keys, _ = confirm(source, [decision], ["organization"], allow_no_matches=True)
    assert load_workbook(io.BytesIO(result)).active["A1"].value != "CUSTOM_CANARY"
    assert "CUSTOM_CANARY" in keys
    result, keys, _ = confirm(source, [decision | {"accepted": False}], ["organization"], allow_no_matches=True)
    assert load_workbook(io.BytesIO(result)).active["A1"].value == "CUSTOM_CANARY"
    assert "CUSTOM_CANARY" not in keys


@pytest.mark.parametrize(
    "override",
    [
        {"id": "forged"},
        {"label": "person"},
        {"part": "wrong!A1"},
        {"start": True},
        {"end": 1000},
        {"text": "changed"},
        {"review_kind": "automatic"},
    ],
)
def test_forged_manual_cell_decisions_refused(override):
    source, decision = manual_source()
    with pytest.raises(OfficeContentError, match=r"pending_decisions|unreviewable_content"):
        confirm(source, [decision | override], ["organization"], allow_no_matches=True)


def test_partial_grapheme_and_overlapping_manual_masks_refused():
    source, decision = manual_source("A\u0301B")
    with pytest.raises(OfficeContentError, match="pending_decisions"):
        confirm(source, [decision | {"end": 1, "text": "A"}], ["organization"], allow_no_matches=True)
    source, decision = manual_source()
    with pytest.raises(OfficeContentError, match="pending_decisions"):
        confirm(
            source, [decision, decision | {"id": f"manual-{uuid.uuid4()}"}], ["organization"], allow_no_matches=True
        )


def test_global_named_formula_inputs_and_local_names_are_conservative():
    from openpyxl.workbook.defined_name import DefinedName

    workbook = load_workbook(io.BytesIO(workbook_bytes(formula="=SUM(Price)")))
    workbook.defined_names.add(DefinedName("Price", attr_text="'Учебный лист'!$B$2"))
    output = io.BytesIO()
    workbook.save(output)
    payload = review(output.getvalue(), ["amount"])
    with pytest.raises(OfficeContentError, match="formula_target") as caught:
        confirm(
            output.getvalue(),
            [dict(item, accepted=True) for item in payload["proposals"]],
            ["amount"],
            allow_no_matches=False,
        )
    assert caught.value.locations == [{"sheet_index": 1, "cell": "B2"}]
    workbook.defined_names.add(DefinedName("Scoped", attr_text="'Учебный лист'!$A$2", localSheetId=0))
    output = io.BytesIO()
    workbook.save(output)
    with pytest.raises(OfficeContentError, match="unsupported_formula"):
        inspect(output.getvalue())
