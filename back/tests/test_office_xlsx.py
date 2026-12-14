"""Synthetic macro removal, raw-part preservation and formula-input refusal."""

import io
import uuid
import zipfile

import pytest
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font

from src.masking.xlsm_input import ExcelInputError, normalize_xlsm_to_xlsx
from src.office.docx import OfficeContentError
from src.office.xlsx import confirm, inspect, review, verify_result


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


def xlsx_with_default_content_type(source: bytes, *, duplicate: bool = False) -> bytes:
    output = io.BytesIO()
    workbook_mime = b"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
    with zipfile.ZipFile(io.BytesIO(source)) as archive, zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as result:
        for name in archive.namelist():
            data = archive.read(name)
            if name == "[Content_Types].xml":
                data = data.replace(b'ContentType="application/xml"', b'ContentType="' + workbook_mime + b'"')
                data = data.replace(
                    b'<Override PartName="/xl/workbook.xml" ContentType="' + workbook_mime + b'"/>', b""
                )
                if duplicate:
                    data = data.replace(
                        b"</Types>", b'<Default Extension="XML" ContentType="application/xml"/></Types>'
                    )
            result.writestr(name, data)
    return output.getvalue()


def test_xml_default_workbook_type_can_be_reviewed_and_masked():
    source = xlsx_with_default_content_type(workbook_bytes())
    payload = review(source, ["person"])
    assert payload["proposals"]
    decisions = [dict(item, accepted=True) for item in payload["proposals"]]
    masked, _, _ = confirm(source, decisions, ["person"], allow_no_matches=False)
    book = load_workbook(io.BytesIO(masked))
    assert book["Учебный лист"]["A2"].value == "[PERSON_1]"
    book.close()


def test_free_text_keeps_full_name_and_other_matches():
    workbook = Workbook()
    roster = workbook.active
    roster.append(["ФИО"])
    name = "Звездов Иван Олегович"
    roster.append([name])
    prose = workbook.create_sheet("Свободный текст")
    prose.append([f"Сотрудник {name}, связь: user@example.invalid, +7 (916) 123-45-67."])
    output = io.BytesIO()
    workbook.save(output)
    labels = ["person", "email", "phone"]
    result = review(output.getvalue(), labels)
    matches = [(item["label"], item["text"]) for item in result["proposals"] if item["sheet"] == prose.title]
    assert ("person", name) in matches
    assert sum(label == "person" for label, _ in matches) == 1
    assert {label for label, _ in matches} == set(labels)
    decisions = [dict(item, accepted=True) for item in result["proposals"]]
    masked, _, _ = confirm(output.getvalue(), decisions, labels, allow_no_matches=False)
    with io.BytesIO(masked) as stream:
        masked_book = load_workbook(stream)
        assert masked_book.worksheets[0]["A2"].value == "[PERSON_1]"
        assert masked_book.worksheets[1]["A1"].value.startswith("Сотрудник [PERSON_1],")
        masked_book.close()


@pytest.mark.parametrize(("heading", "length"), [("Полис ОМС", 16), ("Банковский счёт", 20)])
def test_unrelated_number_keeps_its_full_value_when_inn_matches_only_inside_it(heading, length):
    workbook = Workbook()
    inn = "770116839013"
    number = ("9" + inn).ljust(length, "8")
    workbook.active.append(["ИНН", heading])
    workbook.active.append([inn, number])
    output = io.BytesIO()
    workbook.save(output)
    source = output.getvalue()
    labels = ["bank_details"]
    proposals = review(source, labels)["proposals"]
    assert [item["text"] for item in proposals] == [inn]
    masked, _, _ = confirm(source, [dict(item, accepted=True) for item in proposals], labels, allow_no_matches=False)
    result = load_workbook(io.BytesIO(masked))
    assert result.active["A2"].value == "[BANK_DETAILS_1]"
    assert result.active["B2"].value == number
    result.close()


@pytest.mark.parametrize(("heading", "number"), [("Описание", "9770116839013888"), ("Полис ОМС", "770116839013")])
def test_inn_remainder_in_unqualified_cell_or_as_whole_value_still_refuses(heading, number):
    workbook = Workbook()
    workbook.active.append(["ИНН", heading])
    workbook.active.append(["770116839013", number])
    output = io.BytesIO()
    workbook.save(output)
    source = output.getvalue()
    labels = ["bank_details"]
    proposals = review(source, labels)["proposals"]
    decisions = [dict(item, accepted=item["cell"] == "A2") for item in proposals]
    with pytest.raises(OfficeContentError, match="accepted_value_remains"):
        confirm(source, decisions, labels, allow_no_matches=False)


@pytest.mark.parametrize("extra", ["none", "unknown_reference", "modified_number", "attribute", "missing_mask"])
def test_shared_string_number_requires_original_value_and_only_qualified_references(extra):
    namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    inn = "770116839013"
    number = f"9{inn}888"
    part = "xl/worksheets/sheet1.xml"
    source = io.BytesIO()
    with zipfile.ZipFile(source, "w") as archive:
        other_cell = '<c r="C2" t="s"><v>0</v></c>' if extra == "unknown_reference" else ""
        mask = "[BANK_DETAILS_2]" if extra == "missing_mask" else "[BANK_DETAILS_1]"
        archive.writestr(
            part,
            f'<worksheet xmlns="{namespace}"><sheetData><row><c r="A2" t="inlineStr"><is><t>{mask}</t>'
            f'</is></c><c r="B2" t="s"><v>0</v></c>{other_cell}</row></sheetData></worksheet>',
        )
        attr = f' data="{inn}"' if extra == "attribute" else ""
        value = f"8{number[1:]}" if extra == "modified_number" else number
        archive.writestr("xl/sharedStrings.xml", f'<sst xmlns="{namespace}"><si><t{attr}>{value}</t></si></sst>')
    accepted = [{"label": "bank_details", "detail_kind": "ИНН", "text": inn}]
    preserved = {(part, "B2"): number}
    masks = {(part, "A2"): "[BANK_DETAILS_1]"}
    if extra == "none":
        verify_result(source.getvalue(), accepted, preserved, masks)
    else:
        with pytest.raises(OfficeContentError, match="accepted_value_remains"):
            verify_result(source.getvalue(), accepted, preserved, masks)


@pytest.mark.parametrize("formula", [False, True])
def test_plain_string_number_is_distinct_but_string_formula_cache_is_checked(formula):
    namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    snils = "11223344595"
    number = f"98{snils}765"
    part = "xl/worksheets/sheet1.xml"
    source = io.BytesIO()
    expression = '<f>"synthetic"</f>' if formula else ""
    with zipfile.ZipFile(source, "w") as archive:
        archive.writestr(
            part,
            f'<worksheet xmlns="{namespace}"><sheetData><row><c r="B2" t="str">{expression}<v>{number}</v>'
            f"</c></row></sheetData></worksheet>",
        )
    accepted = [{"label": "snils", "text": snils}]
    preserved = {(part, "B2"): number}
    if formula:
        with pytest.raises(OfficeContentError, match="accepted_value_remains"):
            verify_result(source.getvalue(), accepted, preserved, {})
    else:
        verify_result(source.getvalue(), accepted, preserved, {})


def test_duplicate_xml_defaults_refused():
    with pytest.raises(ExcelInputError, match="Тип содержимого"):
        inspect(xlsx_with_default_content_type(workbook_bytes(), duplicate=True))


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
