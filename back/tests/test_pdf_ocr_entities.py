"""Selected existing detector types are mapped to independent OCR regions."""

import json

import pytest
from PIL import Image, ImageDraw

from src.pdf_ocr import service
from src.pdf_ocr.entities import filter_table_spanning_words, find_entities, type_catalogue, validate_types
from src.pdf_ocr.geometry import Word
from src.pdf_ocr.limits import PdfReviewError
from src.pdf_ocr.service import validate_decisions


def _words(lines: list[str]) -> list[Word]:
    result = []
    for row, text in enumerate(lines):
        x = 20
        for token in text.split():
            result.append(Word(token, x, 30 + row * 80, len(token) * 12, 24, 95))
            x += len(token) * 12 + 10
    return result


def test_all_original_attribute_types_reuse_text_detectors():
    lines = [
        "ФИО: Иванов Иван Иванович",
        "Организация: ООО «Тестовая Компания»",
        "СНИЛС: 112-233-445 95",
        "Паспорт РФ: 00 01 000001",
        "Телефон: +7 900 123-45-67",
        "Email: test@example.org",
        "Сайт: https://example.org",
        "Адрес: г. Тестоград, ул. Примерная, д. 10",
        "ИНН: 7707083893",
        "Цена 1 250 руб. НДС 20%",
    ]
    image = Image.new("RGB", (2600, 1500), "white")
    labels = tuple(item["id"] for item in type_catalogue()["labels"])
    proposals = find_entities(_words(lines), image, labels)
    found = {item["label"] for item in proposals}
    assert set(labels) <= found
    assert all(item["decision"] == "pending" and item["regions"] and item["label_title"] for item in proposals)
    assert [item["value"] for item in proposals if item["label"] == "amount"] == ["1250"]
    assert next(item for item in proposals if item["label"] == "snils")["checksum_valid"] is True


def test_selection_filters_before_review_and_keeps_equal_occurrences_independent():
    image = Image.new("RGB", (1800, 800), "white")
    words = _words(["Иванов Иван Иванович; цена 1 250 руб.", "Иванов Иван Иванович; цена 1 250 руб."])
    people = find_entities(words, image, ("person",))
    assert len(people) == 2
    assert all(item["label"] == "person" for item in people)
    assert people[0]["box"] != people[1]["box"]
    money = find_entities(words, image, ("amount",))
    assert len(money) == 2
    assert all(item["label"] == "amount" for item in money)
    assert "amount" not in type_catalogue()["default_types"]


@pytest.mark.parametrize("ruled", [False, True])
@pytest.mark.parametrize("number", ["766200", "766200,5"])
def test_stacked_table_numbers_are_not_one_passport(ruled, number):
    image = Image.new("RGB", (700, 400), "white")
    if ruled:
        draw = ImageDraw.Draw(image)
        for x in (100, 400):
            draw.line((x, 0, x, 350), fill="black", width=2)
        draw.line((100, 62, 400, 62), fill="black", width=2)
    words = [Word("8520", 300, 40, 44, 16, 95), Word(number, 256, 66, 88, 16, 95)]
    assert find_entities(words, image, ("passport_ru",)) == []


def test_horizontal_cell_border_stops_cross_row_person():
    image = Image.new("RGB", (700, 400), "white")
    draw = ImageDraw.Draw(image)
    for x in (100, 600):
        draw.line((x, 0, x, 350), fill="black", width=2)
    draw.line((100, 62, 600, 62), fill="black", width=2)
    words = [
        Word("Иванов", 120, 40, 70, 16, 95),
        Word("Иван", 120, 66, 50, 16, 95),
        Word("Иванович", 180, 66, 90, 16, 95),
    ]
    found = find_entities(words, image, ("person",))
    assert all(len(item["regions"]) == 1 for item in found)
    assert all("Иванов Иван" not in item["text"] for item in found)


def test_tall_ocr_token_crossing_three_table_rows_is_not_an_entity(tmp_path, monkeypatch):
    image = Image.new("RGB", (720, 240), "white")
    draw = ImageDraw.Draw(image)
    for y in (60, 90):
        draw.line((40, y, 600, y + 1), fill="black", width=3)
    false_person = Word("Иванов Иван Иванович", 80, 45, 230, 62, 95)
    false_money = Word("1200 руб.", 320, 45, 58, 62, 95)
    separate = [
        Word("Цена", 420, 42, 42, 16, 95),
        Word("350 руб.", 470, 42, 80, 16, 95),
        Word("Скидка", 420, 70, 68, 16, 95),
        Word("Налог", 420, 101, 60, 16, 95),
    ]
    tokens = [false_person, false_money, *separate]
    kept, discarded = filter_table_spanning_words(tokens, image)
    assert discarded == [false_person, false_money]
    assert kept == separate
    result = find_entities(kept, image, ("person", "amount"))
    assert [(hit["label"], hit["value"]) for hit in result] == [("amount", "350")]
    assert filter_table_spanning_words(tokens, Image.new("RGB", image.size, "white")) == (tokens, [])
    source = tmp_path / "source.pdf"
    image.save(source, resolution=200)
    monkeypatch.setattr(service, "prepare", lambda _image: (image.copy(), [], {}))
    monkeypatch.setattr(service, "recognize", lambda *_: tokens)
    service.analyze(
        source, tmp_path, include_amounts=True, selected_types=("person", "amount"), progress=lambda _: None
    )
    page = json.loads((tmp_path / "review.json").read_bytes())["pages"][0]
    assert page["ocr_status"] == "partial"
    assert page["ocr_warning_regions"] == [[80, 45, 310, 107], [320, 45, 378, 107]]
    assert {word["text"] for word in page["words"]} == {word.text for word in separate}
    assert [(hit["label"], hit["value"]) for hit in page["candidates"]] == [("amount", "350")]


def test_wrapped_name_inside_one_cell_remains_detectable():
    image = Image.new("RGB", (700, 400), "white")
    words = [
        Word("Иванов", 120, 40, 70, 16, 95),
        Word("Иван", 120, 66, 50, 16, 95),
        Word("Иванович", 180, 66, 90, 16, 95),
    ]
    found = find_entities(words, image, ("person",))
    assert len(found) == 1
    assert found[0]["text"].split() == ["Иванов", "Иван", "Иванович"]
    assert len(found[0]["regions"]) == 2


def test_wrapped_address_inside_one_cell_remains_detectable():
    words = [
        Word("Адрес: г. Тестоград,", 20, 40, 180, 16, 95),
        Word("ул. Примерная, д. 10", 20, 66, 180, 16, 95),
    ]
    found = find_entities(words, Image.new("RGB", (700, 400), "white"), ("address",))
    assert len(found) == 1
    assert "Тестоград" in found[0]["text"]
    assert "Примерная" in found[0]["text"]
    assert len(found[0]["regions"]) == 2


@pytest.mark.parametrize("value", ["0001 000001", "00-01 № 000001", "серия 00-01, номер: 000001"])
def test_passport_on_one_visual_row_keeps_exact_regions(value):
    words = _words(["Паспорт РФ: " + value])
    found = find_entities(words, Image.new("RGB", (1400, 400), "white"), ("passport_ru",))
    assert len(found) == 1
    assert found[0]["text"].endswith("000001")
    assert len(found[0]["regions"]) == 1


@pytest.mark.parametrize("value", [[], ["unknown"], ["person", "person"], None, "person"])
def test_empty_unknown_and_duplicate_types_are_rejected(value):
    with pytest.raises(ValueError, match="Выберите"):
        validate_types(value)


def test_export_cannot_bypass_selected_types_or_accept_overlapping_entities():
    candidates = [
        {"id": "p1-c1", "page": 1, "raster_sha256": "pixels", "label": "person", "regions": [[10, 10, 100, 30]]},
        {"id": "p1-c2", "page": 1, "raster_sha256": "pixels", "label": "amount", "regions": [[150, 10, 200, 30]]},
    ]
    review = {
        "analysis_id": "analysis",
        "source_sha256": "source",
        "selected_types": ["person", "amount"],
        "pages": [
            {
                "page": 1,
                "width": 500,
                "height": 500,
                "raster_sha256": "pixels",
                "ocr_status": "ready",
                "candidates": candidates,
            }
        ],
    }
    request = {
        "analysis_id": "analysis",
        "source_sha256": "source",
        "selected_types": ["person", "amount"],
        "decisions": [{**item, "decision": "accepted"} for item in candidates],
        "manual_reviewed": [],
    }
    assert len(validate_decisions(review, request)[1]) == 2
    request["decisions"][0]["label"] = "organization"
    with pytest.raises(PdfReviewError, match="pdf_invalid_decisions"):
        validate_decisions(review, request)
    request["decisions"][0].update(label="person", review_kind="manual", regions=[[10, 10, 190, 30]])
    with pytest.raises(PdfReviewError, match="pdf_region_conflict"):
        validate_decisions(review, request)
    request["selected_types"] = ["person"]
    with pytest.raises(PdfReviewError, match="pdf_stale_review"):
        validate_decisions(review, request)


def test_submission_fingerprint_includes_runtime_and_explicit_selection(monkeypatch, tmp_path):
    from src.pdf_ocr import router

    source = tmp_path / "synthetic.pdf"
    source.write_bytes(b"%PDF-synthetic")
    seen = []
    monkeypatch.setattr(router, "runtime_digest", lambda: "runtime-a")

    def enqueue(*args: object, **kwargs: object) -> object:
        payload = kwargs["keys_bytes"]
        assert isinstance(payload, bytes)
        seen.append(json.loads(payload))
        return object()

    monkeypatch.setattr(router, "enqueue_from_path", enqueue)
    router._submit(source, "source", include=False, labels=("person",))
    monkeypatch.setattr(router, "runtime_digest", lambda: "runtime-b")
    router._submit(source, "source", include=True, labels=("amount",))
    assert seen[0]["runtime_digest"] == "runtime-a"
    assert seen[1]["runtime_digest"] == "runtime-b"
    assert seen[0]["selected_types"] == ["person"]
    assert seen[1]["selected_types"] == ["amount"]
