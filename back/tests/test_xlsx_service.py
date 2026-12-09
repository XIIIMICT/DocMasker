"""XLSX review keeps decisions tied to detected cells and original spans."""

import json
import zipfile
from io import BytesIO
from unittest.mock import Mock

import pytest
from httpx2 import ASGITransport, AsyncClient
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font
from openpyxl.worksheet.table import Table

from src.main import app
from src.masking import xlsx_service
from src.masking.mapping import parse_keys_yaml, placeholders_from_document, validate_keys_yaml
from src.masking.review_cache import ReviewCache
from src.masking.rule_based import RuleBasedMasker
from src.masking.schemas import XlsxAssignment, XlsxRangeAssignment, XlsxTextAssignment
from src.masking.xlsx_service import (
    apply_xlsx_review_in_memory,
    inspect_xlsx_in_memory,
    preview_xlsx_in_memory,
    review_xlsx_in_memory,
    review_xlsx_preview_in_memory,
    search_xlsx_review_in_memory,
    unmask_xlsx_in_memory,
)


def _workbook_bytes() -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    assert sheet is not None
    sheet.title = "Контакты"
    sheet["A1"] = "ФИО"
    sheet["B1"] = "Телефон"
    sheet["D1"] = "ИНН"
    sheet["A2"] = "Иван Петров"
    sheet["A2"].font = Font(bold=True)
    sheet["B2"] = "+7 900 123-45-67"
    sheet["C2"] = "=SUM(1, 2)"
    sheet["D2"] = 1_234_567_890
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def test_review_marks_configured_dictionary_matches_in_workbook() -> None:
    workbook = Workbook()
    sheet = workbook.active
    assert sheet is not None
    sheet.title = "Организации"
    sheet["A1"] = "АО «Росхим»"
    output = BytesIO()
    workbook.save(output)

    review = review_xlsx_in_memory(output.getvalue(), RuleBasedMasker())
    proposals = review["proposals"]
    assert isinstance(proposals, list)
    dictionary_hits = [item for item in proposals if item["dictionary_match"]]
    assert len(dictionary_hits) == 1
    assert "Росхим" in dictionary_hits[0]["text"]


def test_xlsx_search_returns_casefolded_matches_with_cell_offsets() -> None:
    workbook = Workbook()
    first = workbook.active
    assert first is not None
    first.title = "Контакты"
    first["A1"] = "КашТаноВ / Каштанов"
    first["B1"] = '="Каштанов"'
    second = workbook.create_sheet("Архив")
    second["C4"] = "КАШТАНОВ"
    second.sheet_state = "hidden"
    output = BytesIO()
    workbook.save(output)

    hits = search_xlsx_review_in_memory(output.getvalue(), text="каштанов")

    assert [(item["sheet"], item["cell"], item["start"], item["end"]) for item in hits] == [
        ("Контакты", "A1", 0, 8),
        ("Контакты", "A1", 11, 19),
        ("Архив", "C4", 0, 8),
    ]


def test_preview_reuses_detections_but_export_revalidates_source_and_decisions(monkeypatch) -> None:
    source = _workbook_bytes()
    masker = RuleBasedMasker()
    monkeypatch.setattr(xlsx_service, "_REVIEW_CACHE", ReviewCache())
    original = xlsx_service._proposals
    count = Mock(wraps=original)
    monkeypatch.setattr(xlsx_service, "_proposals", count)
    review = review_xlsx_in_memory(source, masker)
    proposals = review["proposals"]
    assert isinstance(proposals, list)
    decisions = [{"id": item["id"], "decision": "pending"} for item in proposals]
    preview_xlsx_in_memory(source, decisions, masker)
    plain = review_xlsx_preview_in_memory(source, decisions, masker, masked=True, decorate=False)
    assert load_workbook(BytesIO(plain))["Контакты"]["A2"].border.left.style is None
    assert count.call_count == 1
    with pytest.raises(ValueError, match="Invalid XLSX review decisions"):
        preview_xlsx_in_memory(source, [{"id": "forged", "decision": "pending"}], masker)
    proposals[0]["text"] = "mutated client response"
    again = review_xlsx_in_memory(source, masker)["proposals"]
    assert isinstance(again, list)
    assert again[0]["text"] != proposals[0]["text"]
    assignments = [XlsxAssignment(sheet="Контакты", axis="column", index=1, label="address")]
    detect = Mock(wraps=xlsx_service._cell_matches)
    monkeypatch.setattr(xlsx_service, "_cell_matches", detect)
    review_xlsx_in_memory(source, masker, assignments)
    assert count.call_count == 2
    assert detect.call_count == 0
    apply_xlsx_review_in_memory(source, [{**item, "decision": "accepted"} for item in decisions], masker)
    assert count.call_count == 3
    assert detect.call_count > 0


def test_explicit_ranges_and_word_selections_preserve_other_matches_and_validate_the_source() -> None:
    workbook = Workbook()
    sheet = workbook.active
    assert sheet is not None
    sheet.title = "Выбор"
    value = "Код 🐕 AB-123 и email sample@example.com"
    sheet["A2"] = value
    sheet["B2"] = "MASK-ME-A"
    sheet["B3"] = "MASK-ME-B"
    sheet["C2"] = "=1+2"
    sheet["C3"] = 1234567890
    output = BytesIO()
    workbook.save(output)
    source = output.getvalue()
    masker = RuleBasedMasker()
    original = review_xlsx_in_memory(source, masker)["proposals"]
    assert isinstance(original, list)
    email_id = next(item["id"] for item in original if item["label"] == "email")
    start = value.index("AB-123")
    text = XlsxTextAssignment(
        sheet="Выбор", axis="text", row=2, column=1, start=start, end=start + 6, value=value, label="snils"
    )
    rectangle = XlsxRangeAssignment(sheet="Выбор", axis="range", top=2, left=2, bottom=3, right=3, label="passport_ru")
    canonical = inspect_xlsx_in_memory(source, sheet="Выбор", row=2, column=1)["selected_cell"]
    assert isinstance(canonical, dict)
    assert canonical["value"] == value
    assert inspect_xlsx_in_memory(source, sheet="Выбор", row=2, column=3)["selected_cell"] == {
        "sheet": "Выбор",
        "row": 2,
        "column": 3,
        "value": "",
        "editable": False,
    }
    proposals = review_xlsx_in_memory(source, masker, [rectangle, text])["proposals"]
    assert isinstance(proposals, list)
    assert next(item["id"] for item in proposals if item["label"] == "email") == email_id
    assert {item["cell"] for item in proposals if item["assigned"]} == {"A2", "B2", "B3", "C3"}
    decisions = [
        {"id": item["id"], "decision": "rejected" if item["cell"] == "B3" else "accepted"} for item in proposals
    ]
    masked, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker, [rectangle, text])
    masked_sheet = load_workbook(BytesIO(masked))["Выбор"]
    assert masked_sheet["A2"].value == "Код 🐕 [SNILS_1] и email [EMAIL_1]"
    assert masked_sheet["B2"].value == "[PASSPORT_RU_1]"
    assert masked_sheet["B3"].value == "MASK-ME-B"
    assert masked_sheet["C2"].value == "=1+2"
    restored = load_workbook(BytesIO(unmask_xlsx_in_memory(masked, keys.placeholders(), keys_yaml=keys.to_yaml())))
    assert restored["Выбор"]["A2"].value == value
    assert restored["Выбор"]["C3"].value == 1234567890
    with pytest.raises(ValueError, match="Stale or invalid"):
        review_xlsx_in_memory(source, masker, [text.model_copy(update={"value": "stale"})])
    with pytest.raises(ValueError, match="Invalid XLSX range"):
        review_xlsx_in_memory(source, masker, [rectangle.model_copy(update={"right": 4})])


@pytest.mark.parametrize("masked", [False, True])
def test_review_display_copy_preserves_source_and_never_decorates_the_export(masked: bool) -> None:
    source = _workbook_bytes()
    masker = RuleBasedMasker()
    proposals = review_xlsx_in_memory(source, masker)["proposals"]
    assert isinstance(proposals, list)
    decisions = [
        {"id": item["id"], "decision": "rejected" if item["cell"] == "B2" else "pending"} for item in proposals
    ]
    preview = load_workbook(BytesIO(review_xlsx_preview_in_memory(source, decisions, masker, masked=masked)))
    sheet = preview["Контакты"]
    assert sheet["A2"].value == ("[PERSON_1]" if masked else "Иван Петров")
    assert sheet["A2"].font.bold is True
    assert sheet["A2"].border.left.style == "medium"
    assert sheet["B2"].value == "+7 900 123-45-67"
    assert sheet["B2"].border.left.style == (None if masked else "medium")
    assert sheet["C2"].value == "=SUM(1, 2)"
    assert load_workbook(BytesIO(source))["Контакты"]["A2"].value == "Иван Петров"
    with pytest.raises(ValueError, match="Invalid XLSX review decisions"):
        apply_xlsx_review_in_memory(source, decisions, masker)
    resolved = [{**item, "decision": "accepted" if item["decision"] == "pending" else "rejected"} for item in decisions]
    exported, _, _ = apply_xlsx_review_in_memory(source, resolved, masker)
    exported_sheet = load_workbook(BytesIO(exported))["Контакты"]
    assert exported_sheet["A2"].value == "[PERSON_1]"
    assert exported_sheet["A2"].border.left.style is None
    assert exported_sheet["B2"].value == "+7 900 123-45-67"


def test_review_previews_real_cells_and_exports_only_accepted_values() -> None:
    source = _workbook_bytes()
    masker = RuleBasedMasker()
    review = review_xlsx_in_memory(source, masker)
    proposals = review["proposals"]
    assert isinstance(proposals, list)
    assert {(item["cell"], item["label"]) for item in proposals} == {
        ("A2", "person"),
        ("B2", "phone"),
        ("D2", "bank_details"),
    }
    sheets = review["sheets"]
    assert isinstance(sheets, list)
    assert sheets[0]["name"] == "Контакты"
    assert {cell["coordinate"]: cell["value"] for cell in sheets[0]["cells"]}["A2"] == "Иван Петров"

    decisions = [
        {"id": item["id"], "decision": "accepted" if item["cell"] == "A2" else "rejected"} for item in proposals
    ]
    masked, keys, entities = apply_xlsx_review_in_memory(source, decisions, masker)
    result = load_workbook(BytesIO(masked))
    sheet = result["Контакты"]
    assert sheet["A2"].value == "[PERSON_1]"
    assert sheet["B2"].value == "+7 900 123-45-67"
    assert sheet["C2"].value == "=SUM(1, 2)"
    assert sheet["D2"].value == 1_234_567_890
    assert sheet["A2"].font.bold is True
    assert len(entities) == 1
    assert parse_keys_yaml(keys.to_yaml()) == {"Физлица": ["Иван Петров"]}


def test_apply_rejects_unknown_or_unresolved_ids_and_ignores_client_spans() -> None:
    source = _workbook_bytes()
    masker = RuleBasedMasker()
    review = review_xlsx_in_memory(source, masker)
    proposals = review["proposals"]
    assert isinstance(proposals, list)
    decisions = [{"id": item["id"], "decision": "accepted"} for item in proposals]

    with pytest.raises(ValueError, match="Unresolved"):
        apply_xlsx_review_in_memory(source, decisions[:1], masker)
    with pytest.raises(ValueError, match="Invalid"):
        apply_xlsx_review_in_memory(source, [*decisions[:-1], {"id": "unknown", "decision": "accepted"}], masker)

    tampered = [{**item, "label": "organization", "text": "changed", "start": 0, "end": 1} for item in decisions]
    masked, keys, _ = apply_xlsx_review_in_memory(source, tampered, masker)
    sheet = load_workbook(BytesIO(masked))["Контакты"]
    assert sheet["A2"].value == "[PERSON_1]"
    assert parse_keys_yaml(keys.to_yaml())["Физлица"] == ["Иван Петров"]


def test_name_headings_propose_the_full_value_in_columns_and_rows() -> None:
    workbook = Workbook()
    columns = workbook.active
    assert columns is not None
    columns.title = "Столбцы"
    columns.append(["Фамилия, имя, отчество", "Условия прохождения стажировки", "Номер телефона"])
    columns.append(["  Ким Ян Сан  ", "Оператор ЭДО", 79_001_234_567])
    columns.append(["Алиев-Заде Рашид Муса оглы", "Привет Иван", None])
    columns.append(["Сунь Лин", "Общий отдел", None])
    columns.append(["[PERSON_7]", None, None])

    rows = workbook.create_sheet("Поля")
    rows.append(["Ф. И. О. клиента", "Алтухов И. В.", "Ким Ян Сан", "Должность", "Директор проектов"])
    rows.append(["Дата рождения", "не указано"])
    rows.append(["ФИО", "Ли", "Нао", "Сан", "Комментарий", "Общий отдел"])
    rows.append(["ФИО:  Ким Ян Сан  "])
    stream = BytesIO()
    workbook.save(stream)
    source = stream.getvalue()
    masker = RuleBasedMasker()

    proposals = review_xlsx_in_memory(source, masker)["proposals"]
    assert isinstance(proposals, list)
    assert {(item["sheet"], item["cell"]): (item["label"], item["text"]) for item in proposals} == {
        ("Столбцы", "A2"): ("person", "Ким Ян Сан"),
        ("Столбцы", "C2"): ("phone", "79001234567"),
        ("Столбцы", "A3"): ("person", "Алиев-Заде Рашид Муса оглы"),
        ("Столбцы", "A4"): ("person", "Сунь Лин"),
        ("Поля", "B1"): ("person", "Алтухов И. В."),
        ("Поля", "C1"): ("person", "Ким Ян Сан"),
        ("Поля", "B3"): ("person", "Ли"),
        ("Поля", "C3"): ("person", "Нао"),
        ("Поля", "D3"): ("person", "Сан"),
        ("Поля", "A4"): ("person", "Ким Ян Сан"),
    }
    assert len(proposals) == 10
    assert all(item["value"][item["start"] : item["end"]] == item["text"] for item in proposals)
    decisions = [{"id": item["id"], "decision": "accepted"} for item in proposals]
    masked, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker)
    result = load_workbook(BytesIO(masked))
    assert result["Столбцы"]["A2"].value == "  [PERSON_1]  "
    assert result["Столбцы"]["B1"].value == "Условия прохождения стажировки"
    assert result["Поля"]["C1"].value == "[PERSON_1]"
    assert result["Поля"]["A4"].value == "ФИО:  [PERSON_1]  "
    assert parse_keys_yaml(keys.to_yaml())["Физлица"].count("Ким Ян Сан") == 1


def test_edited_ranges_use_exact_cell_text_and_reject_overlaps() -> None:
    workbook = Workbook()
    sheet = workbook.active
    assert sheet is not None
    sheet["A1"] = "📋 Почта qa@example.test; телефон +7 900 123-45-67"
    stream = BytesIO()
    workbook.save(stream)
    source = stream.getvalue()
    masker = RuleBasedMasker()
    proposals = review_xlsx_in_memory(source, masker)["proposals"]
    assert isinstance(proposals, list)
    email, phone = proposals

    def decisions(end: int) -> list[dict[str, object]]:
        return [
            {"id": email["id"], "decision": "accepted", "range": {"start": email["start"], "end": end}},
            {"id": phone["id"], "decision": "accepted"},
        ]

    with pytest.raises(ValueError, match="Overlapping"):
        apply_xlsx_review_in_memory(source, decisions(phone["start"] + 1), masker)
    with pytest.raises(ValueError, match="Invalid XLSX review range"):
        apply_xlsx_review_in_memory(source, decisions(len(email["value"]) + 1), masker)

    masked, keys, _ = apply_xlsx_review_in_memory(source, decisions(email["end"] + 1), masker)
    result = load_workbook(BytesIO(masked)).active
    assert result is not None
    assert result["A1"].value == "📋 Почта [EMAIL_1] телефон [PHONE_1]"
    assert parse_keys_yaml(keys.to_yaml())["Email"] == ["qa@example.test;"]


def test_column_headers_disambiguate_identifiers_and_restore_numbers() -> None:
    workbook = Workbook()
    sheet = workbook.active
    assert sheet is not None
    sheet.append(["Тестовый реестр"])
    sheet.append(["  ИнН организации  ", "Номер СНИЛС", "Контактный_телефон", "Сумма"])
    sheet.append([9_001_234_567, 79_001_234_567, 79_001_234_567, 79_001_234_567])
    sheet.append(["9001234567", 1_234_567_895, 89_001_234_567, 100.25])
    sheet.append([123_456_789_012, 1_234_567_890.5, "=C3"])
    sheet.append([11_111_111_111, " 000-000-000 01 ", True])
    sheet.append([])
    sheet.append(["Код", "Сумма", "Номер заказа"])
    sheet.append([9_001_234_567, 79_001_234_567, 79_001_234_567])
    sheet["B4"].number_format = "00000000000"
    other = workbook.create_sheet("Без заголовков")
    other.append([9_001_234_567, 79_001_234_567, 79_001_234_567])
    output = BytesIO()
    workbook.save(output)

    source = output.getvalue()
    masker = RuleBasedMasker()
    review = review_xlsx_in_memory(source, masker)
    proposals = review["proposals"]
    assert isinstance(proposals, list)
    assert {item["cell"]: (item["label"], item["text"]) for item in proposals} == {
        "A3": ("bank_details", "9001234567"),
        "B3": ("snils", "79001234567"),
        "C3": ("phone", "79001234567"),
        "A4": ("bank_details", "9001234567"),
        "B4": ("snils", "01234567895"),
        "C4": ("phone", "89001234567"),
        "A5": ("bank_details", "123456789012"),
        "B6": ("snils", "000-000-000 01"),
    }
    assert len(proposals) == 8
    assert all(item["sheet"] == sheet.title for item in proposals)
    assert proposals[0]["detail_kind"] == "ИНН"
    sheets = review["sheets"]
    assert isinstance(sheets, list)
    preview = {cell["coordinate"]: cell["value"] for cell in sheets[0]["cells"]}
    assert all(preview[item["cell"]][item["start"] : item["end"]] == item["text"] for item in proposals)

    decisions = [
        {"id": item["id"], "decision": "rejected" if item["cell"] == "C4" else "accepted"} for item in proposals
    ]
    masked, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker)
    result = load_workbook(BytesIO(masked))[sheet.title]
    assert result["A3"].value == result["A4"].value == "[BANK_DETAILS_1]"
    assert result["B3"].value == "[SNILS_1]"
    assert result["C3"].value == "[PHONE_1]"
    assert result["C4"].value == 89_001_234_567
    assert result["C5"].value == "=C3"
    assert result["D3"].value == 79_001_234_567
    assert result["A9"].value == 9_001_234_567

    keys_yaml = keys.to_yaml()
    document = validate_keys_yaml(keys_yaml)
    assert document["Банковские реквизиты"] == ["9001234567", "123456789012"]
    restored = unmask_xlsx_in_memory(masked, placeholders_from_document(document), keys_yaml=keys_yaml)
    restored_sheet = load_workbook(BytesIO(restored))[sheet.title]
    assert restored_sheet["A3"].data_type == restored_sheet["B3"].data_type == restored_sheet["C3"].data_type == "n"
    assert restored_sheet["A3"].value == 9_001_234_567
    assert restored_sheet["A4"].value == "9001234567"
    assert restored_sheet["A4"].data_type == "s"
    assert restored_sheet["B4"].value == 1_234_567_895
    assert restored_sheet["B4"].number_format == "00000000000"
    assert restored_sheet["B6"].value == " 000-000-000 01 "


def test_axis_assignments_cover_hidden_preview_cells_and_share_export_plan() -> None:
    workbook = Workbook()
    sheet = workbook.active
    assert sheet is not None
    sheet.title = "Реестр"
    sheet.append(["Порядок", "Поле из таблицы", "Проверка"])
    sheet.append([1, "Sample route alpha", "=1+2"])
    sheet.add_table(Table(displayName="Registry", ref="A1:C2"))
    sheet["B33"] = "Sample route beta"
    sheet["C33"] = -12.5
    sheet["C33"].number_format = "0.00"
    sheet["D33"] = "=C33*2"
    sheet["J33"] = "Sample value gamma"
    other = workbook.create_sheet("Другой лист")
    other["B33"] = "Sample route beta"
    stream = BytesIO()
    workbook.save(stream)
    source = stream.getvalue()
    masker = RuleBasedMasker()

    before = review_xlsx_in_memory(source, masker)["sheets"]
    assert isinstance(before, list)
    assert "B33" not in {cell["coordinate"] for cell in before[0]["cells"]}
    assignments = [
        XlsxAssignment(sheet=sheet.title, axis="column", index=2, label="address"),
        XlsxAssignment(sheet=sheet.title, axis="row", index=33, label="person"),
    ]
    proposals = review_xlsx_in_memory(source, masker, assignments)["proposals"]
    assert isinstance(proposals, list)
    assert {item["cell"]: (item["label"], item["text"]) for item in proposals} == {
        "B2": ("address", "Sample route alpha"),
        "B33": ("person", "Sample route beta"),
        "C33": ("person", "-12.5"),
        "J33": ("person", "Sample value gamma"),
    }
    assert all(item["sheet"] == sheet.title and item["assigned"] for item in proposals)
    decisions = [
        {"id": item["id"], "decision": "rejected" if item["cell"] == "J33" else "pending"} for item in proposals
    ]
    preview = preview_xlsx_in_memory(source, decisions, masker, assignments)
    assert preview["markers"] == dict(
        zip((item["id"] for item in proposals[:3]), ["[ADDRESS_1]", "[PERSON_1]", "[PERSON_2]"], strict=True)
    )
    with pytest.raises(ValueError, match="Invalid XLSX review decisions"):
        apply_xlsx_review_in_memory(source, decisions, masker, assignments)
    for decision in decisions[:3]:
        decision["decision"] = "accepted"
    masked, keys, _ = apply_xlsx_review_in_memory(source, decisions, masker, assignments)
    assert isinstance(preview["keys"], str)
    assert parse_keys_yaml(preview["keys"]) == parse_keys_yaml(keys.to_yaml())
    output = load_workbook(BytesIO(masked))
    assert output[sheet.title]["B1"].value == "Поле из таблицы"
    assert output[sheet.title]["B2"].value == "[ADDRESS_1]"
    assert output[sheet.title]["B33"].value == "[PERSON_1]"
    assert output[sheet.title]["D33"].value == "=C33*2"
    assert output[sheet.title]["J33"].value == "Sample value gamma"
    assert output[other.title]["B33"].value == "Sample route beta"
    restored = unmask_xlsx_in_memory(masked, keys.placeholders(), keys_yaml=keys.to_yaml())
    restored_sheet = load_workbook(BytesIO(restored))[sheet.title]
    assert restored_sheet["C33"].value == -12.5
    assert restored_sheet["C33"].data_type == "n"
    assert restored_sheet["C33"].number_format == "0.00"


async def test_xlsx_preview_endpoint_requires_valid_targets_and_only_exports_accepted() -> None:
    source = _workbook_bytes()
    files = {"file": ("sample.xlsx", source)}
    axis = {"sheet": "Контакты", "axis": "column", "index": 1, "label": "address"}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        invalid = await client.post(
            "/api/review-xlsx", files=files, data={"assignments": json.dumps([{**axis, "index": 10}])}
        )
        assert invalid.status_code == 422
        data = {"assignments": json.dumps([axis])}
        reviewed = await client.post("/api/review-xlsx", files=files, data=data)
        assert reviewed.status_code == 200
        assert reviewed.headers["cache-control"] == "no-store"
        proposals = reviewed.json()["proposals"]
        assert proposals[0]["label"] == "address"
        data["decisions"] = json.dumps([{"id": item["id"], "decision": "pending"} for item in proposals])
        preview = await client.post("/api/apply-xlsx-review", files=files, data={**data, "preview": "true"})
        assert preview.status_code == 200
        assert preview.headers["cache-control"] == "no-store"
        assert preview.json()["markers"][proposals[0]["id"]] == "[ADDRESS_1]"
        assert (await client.post("/api/apply-xlsx-review", files=files, data=data)).status_code == 422


async def test_direct_xlsx_mask_archive_reports_real_statistics() -> None:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/mask-file",
            files={
                "file": (
                    "sample.xlsx",
                    _workbook_bytes(),
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
        )

    assert response.status_code == 200
    with zipfile.ZipFile(BytesIO(response.content)) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["statistics"]["total_occurrences"] == 3
        assert manifest["statistics"]["occurrences_by_label"] == {"person": 1, "phone": 1, "bank_details": 1}
        masked_bytes = archive.read("sample (замаскированный).xlsx")
        keys_yaml = archive.read("sample (ключи демаскировки).yaml").decode("utf-8")
        workbook = load_workbook(BytesIO(masked_bytes))
        assert workbook["Контакты"]["A2"].value == "[PERSON_1]"
        assert workbook["Контакты"]["B2"].value == "[PHONE_1]"
        assert workbook["Контакты"]["D2"].value == "[BANK_DETAILS_1]"

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        restored_response = await client.post(
            "/api/unmask-file",
            data={"keys": keys_yaml},
            files={
                "file": (
                    "sample (замаскированный).xlsx",
                    masked_bytes,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
        )
    assert restored_response.status_code == 200
    with zipfile.ZipFile(BytesIO(restored_response.content)) as archive:
        restored = load_workbook(BytesIO(archive.read("sample (демаскированный).xlsx")))
        assert restored["Контакты"]["A2"].value == "Иван Петров"
        assert restored["Контакты"]["B2"].value == "+7 900 123-45-67"
        assert restored["Контакты"]["D2"].value == 1_234_567_890
