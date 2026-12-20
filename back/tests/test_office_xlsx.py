"""Synthetic macro removal, raw-part preservation and formula-input refusal."""

import io
import uuid
import zipfile

import pytest
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font

from src.masking.xlsm_input import normalize_xlsm_to_xlsx
from src.office.errors import OfficeContentError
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
    with pytest.raises(OfficeContentError, match="unsupported_workbook"):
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
    with pytest.raises(OfficeContentError, match="overlapping_masks"):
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


def _package(source: bytes, update: dict[str, bytes]) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source)) as archive, zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as result:
        for name in archive.namelist():
            result.writestr(name, update.get(name, archive.read(name)))
        for name in update.keys() - set(archive.namelist()):
            result.writestr(name, update[name])
    return output.getvalue()


def _change(source: bytes, part: str, old: bytes, new: bytes) -> bytes:
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        content = archive.read(part)
    assert old in content
    return _package(source, {part: content.replace(old, new)})


def _save(book: Workbook) -> bytes:
    stream = io.BytesIO()
    book.save(stream)
    return stream.getvalue()


def _manual(block: dict, label: str, start=0, end=None) -> dict:
    return {
        "id": f"manual-{uuid.uuid4()}",
        "part": block["part"],
        "review_kind": "manual",
        "label": label,
        "text": block["text"][start:end],
        "start": start,
        "end": len(block["text"]) if end is None else end,
        "accepted": True,
    }


def test_xlsm_is_identified_before_normalization_and_the_pair_recovers_all_original_bytes():
    from src.office.recovery import restore_original, seal_pair

    original = xlsm(workbook_bytes())
    with pytest.raises(OfficeContentError, match="format_mismatch"):
        inspect(original, expected_kind="xlsx")
    with pytest.raises(OfficeContentError, match="format_mismatch"):
        inspect(workbook_bytes(), expected_kind="xlsm")
    with pytest.raises(OfficeContentError, match="format_mismatch"):
        review(original, ["person"])
    info = inspect(original, expected_kind="xlsm")
    normalized = info["source"]
    assert info["kind"] == "xlsm"
    assert normalized == inspect(original)["source"]
    assert inspect(normalized)["kind"] == "xlsx"
    items = review(normalized, ["person"])["proposals"]
    data, _, _ = confirm(
        normalized, [{"id": item["id"], "accepted": True} for item in items], ["person"], allow_no_matches=False
    )
    capsule = seal_pair(original, data, "xlsm")
    restored, kind = restore_original(data, capsule)
    assert (restored, kind) == (original, "xlsm")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert all("vba" not in name.lower() and b"vbaProject" not in archive.read(name) for name in archive.namelist())


def test_unresolved_duplicate_and_wrong_typed_decisions_are_rejected_and_empty_analysis_needs_consent():
    source = workbook_bytes()
    item = review(source, ["person"])["proposals"][0]
    accepted = {"id": item["id"], "accepted": True}
    for choices in ([], [accepted, accepted], [accepted | {"accepted": 1}], [{"id": [], "accepted": True}]):
        with pytest.raises(OfficeContentError, match="pending_decisions"):
            confirm(source, choices, ["person"], allow_no_matches=False)
    with pytest.raises(OfficeContentError, match="no_matches_confirmation_required"):
        confirm(source, [], ["email"], allow_no_matches=False)
    assert confirm(source, [], ["email"], allow_no_matches=True)[0]


def test_hidden_inputs_and_cross_sheet_references_are_reviewable_but_protected_even_for_manual_masks():
    book = Workbook()
    sheet = book.active
    sheet.title = "Открытый"
    sheet["B1"] = "=SUM('Скрытый лист'!$B$2:$C$4)"
    hidden = book.create_sheet("Скрытый лист")
    hidden.sheet_state = "veryHidden"
    hidden["B2"] = "first@example.org"
    hidden["C4"] = "second@example.org"
    hidden["D3"] = "outside@example.org"
    hidden["B5"] = "below@example.org"
    source = _save(book)
    payload = review(source, ["email"])
    by_address = {p["cell"]: p for p in payload["proposals"]}
    assert all(p["hidden"] for p in by_address.values())
    assert {key for key, p in by_address.items() if p["formula_target"]} == {"B2", "C4"}
    assert by_address["C4"]["rejection_reason"] == "formula_target"
    choices = [{"id": p["id"], "accepted": not p["formula_target"]} for p in by_address.values()]
    result, _, _ = confirm(source, choices, ["email"], allow_no_matches=False)
    reopened = load_workbook(io.BytesIO(result))
    assert reopened.worksheets[1].sheet_state == "veryHidden"
    assert reopened.worksheets[1]["D3"].value == "[EMAIL_1]"
    assert reopened.worksheets[1]["B5"].value == "[EMAIL_2]"
    assert reopened.worksheets[0]["B1"].value == sheet["B1"].value
    for block in (b for b in payload["blocks"] if b.get("formula_target")):
        with pytest.raises(OfficeContentError, match="formula_target"):
            confirm(source, [*choices, _manual(block, "email")], ["email"], allow_no_matches=False)


def test_merge_borders_and_hidden_dimensions_survive_and_short_amounts_do_not_match_structural_ids():
    book = Workbook()
    sheet = book.active
    sheet["A1"] = "Цена, руб."
    sheet["A2"] = 1
    sheet["A3"] = 0
    sheet.merge_cells("C2:D2")
    sheet["C2"] = "test@example.org"
    sheet.column_dimensions["C"].hidden = True
    sheet.row_dimensions[3].hidden = True
    sheet["C2"].font = Font(bold=True)
    source = _save(book)
    labels = ["email", "amount"]
    items = review(source, labels)["proposals"]
    assert {p["cell"] for p in items if p["hidden"]} == {"A3", "C2"}
    result, _, _ = confirm(
        source, [{"id": p["id"], "accepted": True} for p in reversed(items)], labels, allow_no_matches=False
    )
    restored = load_workbook(io.BytesIO(result)).active
    assert restored["A2"].value == "[AMOUNT_1]"
    assert restored["A3"].value == "[AMOUNT_2]"
    assert restored["C2"].value == "[EMAIL_1]"
    assert "C2:D2" in restored.merged_cells
    assert restored["C2"].font.bold
    assert restored.row_dimensions[3].hidden
    assert restored.column_dimensions["C"].hidden


def test_manual_amounts_need_exact_text_and_numeric_cells_are_indivisible():
    book = Workbook()
    book.active["A1"] = 345
    book.active["B1"] = "платёж 34,99"
    source = _save(book)
    payload = review(source, ["amount"])
    a, b = (item for item in payload["blocks"] if item["category"] == "cell")
    for item in (_manual(a, "amount", 0, 1), _manual(b, "amount", 0, 6)):
        with pytest.raises(OfficeContentError, match="pending_decisions"):
            confirm(source, [item], ["amount"], allow_no_matches=True)
    result, _, _ = confirm(source, [_manual(a, "amount"), _manual(b, "amount", 7)], ["amount"], allow_no_matches=True)
    sheet = load_workbook(io.BytesIO(result)).active
    assert sheet["A1"].value == "[AMOUNT_1]"
    assert sheet["B1"].value == "платёж [AMOUNT_2]"


def test_referenced_values_in_data_validation_and_cache_removal():
    from openpyxl.worksheet.datavalidation import DataValidation

    book = Workbook()
    sheet = book.active
    sheet["A1"] = "blocked@example.org"
    sheet["A2"] = "allow@example.org"
    sheet["A3"] = "=2+3"
    validation = DataValidation(type="list", formula1="$A$1")
    validation.add("B3")
    sheet.add_data_validation(validation)
    source = _change(_save(book), "xl/worksheets/sheet1.xml", b"<f>2+3</f><v></v>", b"<f>2+3</f><v>998877</v>")
    items = review(source, ["email"])["proposals"]
    assert [item["formula_target"] for item in items] == [True, False]
    output, _, _ = confirm(
        source,
        [{"id": item["id"], "accepted": not item["formula_target"]} for item in items],
        ["email"],
        allow_no_matches=False,
    )
    with zipfile.ZipFile(io.BytesIO(output)) as archive:
        assert b"998877" not in archive.read("xl/worksheets/sheet1.xml")
        assert b"<f>2+3</f>" in archive.read("xl/worksheets/sheet1.xml")


@pytest.mark.parametrize(
    ("old", "new"),
    [
        (b'<c r="A2"', b'<c r="A1"'),
        (b'<c r="A2"', b'<c r="XFE2"'),
        (b'<c r="A2"', b'<c r="a2"'),
        (b'<c r="A2"', b'<c r="A3"'),
        (b"<f>B2*2</f>", b'<f t="array" ref="C2:D2">B2*2</f>'),
        (b"<f>B2*2</f>", b"<f>B2*2</f><f>A2*2</f>"),
        (b"</worksheet>", b'<mergeCells><mergeCell ref="A1:XFD1048576"/></mergeCells></worksheet>'),
        (b"</worksheet>", b"<oleObjects/></worksheet>"),
    ],
)
def test_preflight_refuses_ambiguous_sheet_structure_and_unbounded_merges(old, new):
    hostile = _change(workbook_bytes(), "xl/worksheets/sheet1.xml", old, new)
    with pytest.raises(OfficeContentError, match=r"unsupported_workbook|unsupported_formula|unreviewable_content"):
        inspect(hostile)


def test_review_does_not_cross_field_or_profile_boundaries():
    book = Workbook()
    sheet = book.active
    sheet.append(["ФИО", "ИНН", "Email"])
    sheet.append(["Иван Петров", 1234567890, "test@example.org"])
    sheet.append([])
    sheet.append(["ФИО:", "Иван", "Петров", "Иванович"])
    source = _save(book)
    assert [p["label"] for p in review(source, ["email"])["proposals"]] == ["email"]
    items = review(source, ["bank_details", "person"])["proposals"]
    assert {(p["label"], p["cell"]) for p in items} == {
        ("person", "A2"),
        ("bank_details", "B2"),
        ("person", "B4"),
        ("person", "C4"),
        ("person", "D4"),
    }


def _shared_book() -> bytes:
    book = Workbook()
    sheet = book.active
    sheet.append(["ONE", "TWO"])
    data = _save(book)
    for address, name, index in ((b"A1", b"ONE", b"0"), (b"B1", b"TWO", b"1")):
        data = _change(
            data,
            "xl/worksheets/sheet1.xml",
            b'<c r="' + address + b'" t="inlineStr"><is><t>' + name + b"</t></is></c>",
            b'<c r="' + address + b'" t="s"><v>' + index + b"</v></c>",
        )
    data = _change(
        data,
        "xl/_rels/workbook.xml.rels",
        b"</Relationships>",
        b'<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings"'
        b' Target="sharedStrings.xml" Id="rId9000"/></Relationships>',
    )
    data = _change(
        data,
        "[Content_Types].xml",
        b"</Types>",
        b'<Override PartName="/xl/sharedStrings.xml"'
        b' ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>',
    )
    return _package(
        data,
        {
            "xl/sharedStrings.xml": (
                b'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="3">'
                b"<si><r><rPr><b/></rPr><t>before user@</t></r><r><t>example.org after</t></r></si>"
                b"<si><t>preserved</t></si><si><t>ORPHAN_CANARY</t></si></sst>"
            )
        },
    )


def test_shared_rich_strings_preserve_neighboring_runs_and_scrub_orphans():
    data = _shared_book()
    (match,) = review(data, ["email"])["proposals"]
    result, _, _ = confirm(data, [{"id": match["id"], "accepted": True}], ["email"], allow_no_matches=False)
    sheet = load_workbook(io.BytesIO(result)).active
    assert sheet["A1"].value == "before [EMAIL_1] after"
    assert sheet["B1"].value == "preserved"
    with zipfile.ZipFile(io.BytesIO(result)) as archive:
        strings = archive.read("xl/sharedStrings.xml")
        assert b"ORPHAN_CANARY" not in strings
        assert b"user@" not in strings
        assert b"preserved" in strings
        assert b"<rPr><b" in archive.read("xl/worksheets/sheet1.xml")


def test_unknown_or_lost_members_are_rejected_without_leaking_parser_details():
    for source in (b"not a workbook", _package(workbook_bytes(), {"xl/externalLinks/externalLink1.xml": b"synthetic"})):
        with pytest.raises(OfficeContentError, match=r"^unsupported_workbook$"):
            review(source, ["email"])
    source = _change(_shared_book(), "xl/worksheets/sheet1.xml", b"<v>1</v>", b"<v>-1</v>")
    with pytest.raises(OfficeContentError, match=r"^unsupported_workbook$"):
        inspect(source)


def test_one_inline_cell_with_multiple_matches_rewrites_right_to_left():
    book = Workbook()
    book.active["A1"] = "  a@example.org then b@example.org  "
    source = _save(book)
    choices = [{"id": p["id"], "accepted": True} for p in review(source, ["email"])["proposals"]]
    result, _, _ = confirm(source, choices[::-1], ["email"], allow_no_matches=False)
    sheet = load_workbook(io.BytesIO(result)).active
    assert sheet["A1"].value == "  [EMAIL_1] then [EMAIL_2]  "


def test_repeated_values_and_literal_markers_in_another_cell_fail_closed():
    book = Workbook()
    book.active.append(["private@example.org", "private@example.org"])
    source = _save(book)
    items = review(source, ["email"])["proposals"]
    decisions = [{"id": item["id"], "accepted": item["cell"] == "A1"} for item in items]
    with pytest.raises(OfficeContentError, match="accepted_value_remains"):
        confirm(source, decisions, ["email"], allow_no_matches=False)
    book.active["B1"] = "[EMAIL_1]"
    source = _save(book)
    (match,) = review(source, ["email"])["proposals"]
    with pytest.raises(OfficeContentError, match="marker_collision"):
        confirm(source, [{"id": match["id"], "accepted": True}], ["email"], allow_no_matches=False)


def test_formula_and_automatic_location_forgery_cannot_bypass_protection():
    source = workbook_bytes()
    (item,) = review(source, ["amount"])["proposals"]
    forged = {"id": item["id"], "accepted": True, "formula_target": False, "sheet": "Скрытый", "cell": "D5"}
    with pytest.raises(OfficeContentError, match="formula_target"):
        confirm(source, [forged], ["amount"], allow_no_matches=False)


def test_numeric_identifier_can_be_reviewed_with_leading_zeroes():
    book = Workbook()
    book.active.append(["ИНН", "СНИЛС", "Телефон"])
    book.active.append([123456789, 11223344595, 79001234567])
    book.active["A2"].number_format = "0000000000"
    labels = ["bank_details", "snils", "phone"]
    source = _save(book)
    items = review(source, labels)["proposals"]
    assert {item["text"] for item in items} == {"0123456789", "11223344595", "79001234567"}
    choices = [{"id": p["id"], "accepted": True} for p in items]
    masked, keys, _ = confirm(source, choices, labels, allow_no_matches=False)
    assert "0123456789" in keys
    assert load_workbook(io.BytesIO(masked)).active["A2"].value == "[BANK_DETAILS_1]"


def test_named_formula_cycles_and_oversized_or_invalid_dependencies_are_rejected():
    from openpyxl.workbook.defined_name import DefinedName

    book = Workbook()
    book.defined_names.add(DefinedName("Alpha", attr_text="Beta"))
    book.defined_names.add(DefinedName("Beta", attr_text="Alpha"))
    book.active["A1"] = "=Alpha"
    with pytest.raises(OfficeContentError, match="unsupported_formula"):
        inspect(_save(book))
    for formula in ("=SUM(A:A)", "=SUM(A1:XFE1)", "=SUM(A1:A1048577)", "=OFFSET(A1,1,1)", "=SUM([Book.xlsx]Sheet!A1)"):
        with pytest.raises(OfficeContentError, match="unsupported_formula"):
            inspect(workbook_bytes(formula=formula))


def test_unbounded_sparse_rectangle_is_refused_before_openpyxl_and_error_is_value_free():
    book = Workbook()
    book.active["XFD1048576"] = "sample@example.org"
    with pytest.raises(OfficeContentError, match=r"^unreviewable_content$"):
        review(_save(book), ["email"])


@pytest.mark.parametrize(
    ("limit", "code"),
    [
        ("MAX_REVIEW_CELLS", "unreviewable_content"),
        ("_MAX_TEXT", "unreviewable_content"),
        ("_MAX_GRID", "unreviewable_content"),
        ("_MAX_XML_NODES", "unreviewable_content"),
        ("_MAX_REFS", "unsupported_formula"),
        ("_MAX_WORKBOOK_BYTES", "unsupported_workbook"),
    ],
)
def test_preflight_budgets_are_applied_before_loading_a_workbook(monkeypatch, limit, code):
    source = workbook_bytes()
    monkeypatch.setattr(f"src.office.xlsx.{limit}", 0)
    monkeypatch.setattr("src.office.xlsx.load_workbook", lambda *_a, **_kw: pytest.fail("unexpected workbook load"))
    with pytest.raises(OfficeContentError, match=f"^{code}$"):
        review(source, ["amount"])


def test_review_and_result_payload_budgets_are_enforced(monkeypatch):
    source = workbook_bytes()
    with monkeypatch.context() as context:
        context.setattr("src.office.xlsx.MAX_PROPOSAL_TEXT", 1)
        with pytest.raises(OfficeContentError, match="unreviewable_content"):
            review(source, ["amount"])
    monkeypatch.setattr("src.office.xlsx.sanitize_envelope", lambda data, _: data + bytes(len(source)))
    monkeypatch.setattr("src.office.xlsx._MAX_WORKBOOK_BYTES", len(source) + 1024)
    choices = [{"id": item["id"], "accepted": False} for item in review(source, ["amount"])["proposals"]]
    with pytest.raises(OfficeContentError, match="unreviewable_content"):
        confirm(source, choices, ["amount"], allow_no_matches=False)


@pytest.mark.parametrize("target", ["Sheet!A1", "Sheet!$A1", "$A$1", "Sheet!$A$1:B3"])
def test_relative_or_ambiguous_named_targets_are_rejected(target):
    from openpyxl.workbook.defined_name import DefinedName

    book = Workbook()
    book.defined_names.add(DefinedName("Alias", attr_text=target))
    book.active["A1"] = "CUSTOM_CANARY"
    book.active["B1"] = "=Alias"
    with pytest.raises(OfficeContentError, match="unsupported_formula"):
        inspect(_save(book))


def test_validation_formula_must_have_a_fixed_target_over_its_entire_range():
    from openpyxl.worksheet.datavalidation import DataValidation

    book = Workbook()
    book.active["A1"] = "CUSTOM_CANARY"
    validation = DataValidation(type="list", formula1="A1")
    validation.add("B1:B10")
    book.active.add_data_validation(validation)
    with pytest.raises(OfficeContentError, match="unsupported_formula"):
        inspect(_save(book))
