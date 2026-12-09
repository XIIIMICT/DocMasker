"""Synthetic grid boundaries and bounded, value-preserving local cell retries."""

import time

import pytest
from PIL import Image, ImageDraw

from src.pdf_ocr.geometry import Word
from src.pdf_to_docx import refine
from src.pdf_to_docx.ruled_tables import reconstruct_ruled


def grid():
    image = Image.new("RGB", (800, 800), "white")
    draw = ImageDraw.Draw(image)
    for x in (100, 400, 700):
        draw.line((x, 200, x, 500), fill="black", width=3)
    for y in (200, 350, 500):
        draw.line((100, y, 700, y), fill="black", width=3)
    words = [
        Word("Количество", 120, 230, 150, 25),
        Word("Цена, руб.", 420, 230, 150, 25),
        Word("20 1250", 350, 380, 180, 25),
    ]
    return image, words


def test_crossing_word_is_never_assigned_to_one_cell_by_guess():
    image, words = grid()
    assert reconstruct_ruled(words, image) is None
    blocks = reconstruct_ruled(words, image, allow_crossing=True)
    assert blocks is not None
    assert len(blocks[0]["refine_cells"]) == 2
    assert blocks[0]["refine_words"] == [[350, 380, 180, 25]]


def test_cell_retry_uses_remaining_budget_and_keeps_real_coordinates(monkeypatch):
    image, words = grid()
    seen = []

    def ocr(crops, path, psm, remaining) -> list[list[Word]]:
        seen.extend((crop.size, psm, remaining) for crop in crops)
        return [[Word(text, 20, 20, 60, 30)] for text in ["20", "1250"]]

    monkeypatch.setattr(refine, "_ocr_batch", ocr)
    corrected = refine.refine_cells(words, image, time.monotonic() - 3)
    assert len(seen) == 2
    assert all(psm == 6 and 0 < budget <= 42 for _, psm, budget in seen)
    blocks = reconstruct_ruled(corrected, image)
    assert blocks is not None
    assert blocks[0]["rows"] == [["Количество", "Цена, руб."], ["20", "1250"]]
    assert "refine_cells" not in blocks[0]


@pytest.mark.parametrize("condition", ["expired", "too_many", "invalid"])
def test_refinement_never_exceeds_bounds_or_calls_ocr_after_deadline(monkeypatch, condition):
    image, words = grid()
    boxes = [[100, 350, 400, 500]]
    if condition == "too_many":
        boxes *= 33
    if condition == "invalid":
        boxes = [[100, 350, 100, 500]]
    monkeypatch.setattr(refine, "reconstruct_ruled", lambda *_args, **_kwargs: [{"refine_cells": boxes}])
    monkeypatch.setattr(refine, "_ocr_batch", lambda *_args: pytest.fail("OCR must not run"))
    assert refine.refine_cells(words, image, time.monotonic() - (46 if condition == "expired" else 0)) == words


def test_empty_retry_cannot_silently_drop_visible_text(monkeypatch):
    image, words = grid()
    ImageDraw.Draw(image).rectangle((140, 380, 200, 410), fill="black")
    monkeypatch.setattr(refine, "_ocr_batch", lambda crops, *_args: [[] for _ in crops])
    assert refine.refine_cells(words, image, time.monotonic()) == words


def test_blank_or_unruled_page_stays_outside_table_inference():
    assert reconstruct_ruled([], Image.new("RGB", (20, 20), "white")) is None
    words = [Word("Обычный текст", 20, 20, 180, 25)]
    assert reconstruct_ruled(words, Image.new("RGB", (800, 800), "white")) is None
