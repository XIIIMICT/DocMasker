"""Synthetic stepped/merged grids keep source and exported coordinates independent of text."""

import copy
import io
import json

import pytest
from openpyxl import load_workbook
from PIL import Image, ImageDraw

from src.pdf_ocr.geometry import Word
from src.pdf_to_docx.layout import reconstruct
from src.pdf_to_docx.provenance import attach_paragraphs, word_snapshot
from src.pdf_to_docx.service import sha
from src.pdf_to_docx.xlsx import create_xlsx


def stepped_grid():
    image = Image.new("RGB", (1000, 900), "white")
    draw = ImageDraw.Draw(image)
    xs = [50, 180, 400, 600, 800, 950]
    for x in xs:
        draw.line((x, 250, x, 800), fill="black", width=3)
    for y in [250, 400, 600, 800]:
        draw.line((50, y, 950, y), fill="black", width=3)
    for x in [400, 950]:
        draw.line((x, 100, x, 250), fill="black", width=3)
    draw.line((400, 100, 950, 100), fill="black", width=3)
    words = [
        Word("Расчёт", 420, 120, 110, 25),
        Word("Количество", 65, 280, 100, 25),
        Word("Описание", 200, 280, 130, 25),
        Word("Цена, руб.", 420, 280, 130, 25),
        Word("НДС, руб.", 620, 280, 130, 25),
        Word("Итого, руб.", 820, 280, 125, 25),
        Word("20", 65, 430, 50, 25),
        Word("Позиция", 200, 430, 110, 25),
        Word("вторая строка", 200, 470, 160, 25),
        Word("1250", 420, 430, 80, 25),
        Word("250", 620, 430, 70, 25),
        Word("1500", 820, 430, 80, 25),
        # A genuine empty price cell must not shift the neighbouring VAT value.
        Word("4", 65, 630, 30, 25),
        Word("50", 620, 630, 50, 25),
        Word("300", 820, 630, 70, 25),
    ]
    return image, words


def test_stepped_merged_heading_preserves_empty_cells_and_multiline_position(tmp_path):
    image, words = stepped_grid()
    blocks, warnings = reconstruct(words, image, include_sources=True)
    assert not warnings
    table = next(block for block in blocks if block["kind"] == "table")
    assert table["rows"] == [
        ["", "", "Расчёт", "", ""],
        ["Количество", "Описание", "Цена, руб.", "НДС, руб.", "Итого, руб."],
        ["20", "Позиция\nвторая строка", "1250", "250", "1500"],
        ["4", "", "", "50", "300"],
    ]
    assert table["merges"] == [[0, 2, 0, 4]]
    assert table["absent_cells"] == [[0, 0], [0, 1]]
    by_address = {(cell["row"], cell["column"]): cell for cell in table["source_cells"]}
    assert by_address[2, 2]["word_ids"] == [9]
    assert by_address[2, 2]["box"] == [400, 400, 600, 600]
    assert by_address[3, 2]["word_ids"] == []
    assert by_address[3, 2]["box"] == [400, 600, 600, 800]
    assert by_address[2, 1]["word_ids"] == [7, 8]
    # Actual workbook output, repeated pages, explicit strings and real coordinates.
    (tmp_path / "source.pdf").write_bytes(b"synthetic")
    review: dict = {
        "analysis_id": "bound",
        "source_sha256": sha(tmp_path / "source.pdf"),
        "pages": [
            {"page": number, "raster_sha256": str(number), "status": "ready", "blocks": copy.deepcopy(blocks)}
            for number in [1, 2]
        ],
    }
    (tmp_path / "review.json").write_text(json.dumps(review))
    request = copy.deepcopy(review)
    for page in request["pages"]:
        page["checked"] = True
    workbook = load_workbook(io.BytesIO(create_xlsx(tmp_path, request)))
    for sheet in workbook:
        assert [sheet.cell(3, col).value for col in [1, 3, 4, 5]] == ["20", "1250", "250", "1500"]
        assert sheet["C4"].value is None
        assert sheet["D4"].value == "50"
        assert sheet["C3"].data_type == "s"
        assert str(next(iter(sheet.merged_cells.ranges))) == "C1:E1"


def test_repeated_paragraph_provenance_and_ambiguous_grid_are_not_guessed():
    image = Image.new("RGB", (1000, 900), "white")
    words = [Word("1250", 30, 30, 80, 25), Word("1250", 30, 130, 80, 25)]
    blocks, _ = reconstruct(words, image, include_sources=True)
    assert [b["word_ids"] for b in blocks] == [[0], [1]]
    assert blocks[0]["source_box"] != blocks[1]["source_box"]


def test_source_snapshot_keeps_original_lexemes_and_records_refinement_ancestry():
    original = [Word("догов0р", 20, 20, 100, 25), Word("1250", 220, 20, 80, 25)]
    refined = [Word("договр", 22, 20, 96, 25), original[1]]
    snapshot = word_snapshot(refined, original)
    assert [word["original_ids"] for word in snapshot] == [[0], [1]]
    assert [word.text for word in original] == ["догов0р", "1250"]
    assert word_snapshot(original, [])[0]["text"] == "догов0р"


def test_table_word_cannot_steal_equal_paragraph_provenance():
    words = [Word("1250", 100, 100, 70, 25), Word("1250", 100, 300, 70, 25)]
    blocks = [
        {"kind": "table", "rows": [["1250"]], "source_cells": [{"word_ids": [0]}]},
        {"kind": "paragraph", "text": "1250"},
        {"kind": "paragraph", "text": "unmatched"},
    ]
    result = attach_paragraphs(blocks, words)
    assert result[1]["word_ids"] == [1]
    assert result[1]["source_box"] == [100, 300, 170, 325]
    assert result[2]["placement_status"] == "unresolved"
    assert "word_ids" not in result[2]


def test_partial_or_disconnected_rules_cannot_assign_price_to_neighbouring_column():
    image, words = stepped_grid()
    # Break a substantial part of an interior divider, leaving no proven merge.
    ImageDraw.Draw(image).rectangle((590, 450, 610, 540), fill="white")
    blocks, warnings = reconstruct(words, image, include_sources=True)
    assert warnings
    assert all(block["kind"] == "paragraph" for block in blocks)
    assert all(block["placement_status"] == "unresolved" for block in blocks)
    assert sorted(identifier for block in blocks for identifier in block["word_ids"]) == list(range(len(words)))


@pytest.mark.parametrize("box", [(280, 180, 40, 40), (80, 280, 40, 40)])
def test_word_centered_on_grid_separator_preserves_source_in_uncertain_fallback(box):
    image = Image.new("RGB", (600, 600), "white")
    draw = ImageDraw.Draw(image)
    for x in [50, 300, 550]:
        draw.line((x, 100, x, 500), fill="black", width=3)
    for y in [100, 300, 500]:
        draw.line((50, y, 550, y), fill="black", width=3)
    words = [Word("1250", *box), Word("20", 350, 350, 40, 25)]
    blocks, warnings = reconstruct(words, image, include_sources=True)
    assert warnings
    assert all(block["kind"] == "paragraph" for block in blocks)
    assert all(block["placement_status"] == "unresolved" for block in blocks)
    assert sorted(identifier for block in blocks for identifier in block["word_ids"]) == [0, 1]
    assert any("1250" in block["text"] for block in blocks)
