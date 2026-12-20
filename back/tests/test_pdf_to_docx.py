import copy
import io
import json

import pytest
from docx import Document
from PIL import Image, ImageDraw

from src.pdf_ocr.geometry import Word
from src.pdf_ocr.limits import PdfReviewError
from src.pdf_to_docx.layout import reconstruct
from src.pdf_to_docx.service import analyze, create_docx, sha


def bound_review(folder, blocks=None, state="ready"):
    (folder / "source.pdf").write_bytes(b"synthetic-source")
    page = {"page": 1, "raster_sha256": "a" * 64, "status": state, "blocks": blocks or []}
    review: dict = {"analysis_id": "bound", "source_sha256": sha(folder / "source.pdf"), "pages": [page]}
    (folder / "review.json").write_text(json.dumps(review))
    request = copy.deepcopy(review)
    request["pages"][0]["checked"] = True
    return request


def texts(data):
    doc = Document(io.BytesIO(data))
    return [p.text for p in doc.paragraphs], [[c.text for row in t.rows for c in row.cells] for t in doc.tables]


@pytest.mark.parametrize("mutation", ["source", "analysis", "page", "raster", "unchecked", "missing", "order"])
def test_reject_stale_or_unchecked_pages(tmp_path, mutation):
    request = bound_review(tmp_path, state="error")
    if mutation == "source":
        (tmp_path / "source.pdf").write_bytes(b"changed")
    elif mutation == "analysis":
        request["analysis_id"] = "other"
    elif mutation == "page":
        request["pages"][0]["page"] = 2
    elif mutation == "raster":
        request["pages"][0]["raster_sha256"] = "other"
    elif mutation == "unchecked":
        request["pages"][0]["checked"] = False
    elif mutation == "missing":
        request["pages"] = []
    else:
        request["pages"] *= 2
    with pytest.raises(PdfReviewError):
        create_docx(tmp_path, request)


def test_complete_ruled_grid_and_ambiguous_fallback():
    image = Image.new("RGB", (1000, 1000), "white")
    draw = ImageDraw.Draw(image)
    for x in (100, 500, 900):
        draw.line((x, 200, x, 800), fill="black", width=3)
    for y in (200, 500, 800):
        draw.line((100, y, 900, y), fill="black", width=3)
    words = [
        Word("Количество", 120, 230, 150, 25),
        Word("Цена, руб.", 520, 230, 150, 25),
        Word("2", 120, 530, 20, 25),
        Word("1250", 520, 530, 60, 25),
    ]
    blocks, warnings = reconstruct(words, image)
    assert not warnings
    assert blocks == [
        {"kind": "table", "source_box": [100, 200, 900, 800], "rows": [["Количество", "Цена, руб."], ["2", "1250"]]}
    ]
    draw.rectangle((495, 400, 505, 600), fill="white")
    blocks, warnings = reconstruct(words, image)
    assert warnings
    assert all(block["kind"] == "paragraph" for block in blocks)
    assert "1250" in " ".join(block["text"] for block in blocks)


def test_short_estimate_table_keeps_columns_and_merged_heading():
    image = Image.new("RGB", (1000, 1400), "white")
    draw = ImageDraw.Draw(image)
    for x in (100, 400, 900):
        draw.line((x, 900, x, 1200), fill="black", width=3)
    draw.line((650, 1000, 650, 1200), fill="black", width=3)
    for y in (900, 1100, 1200):
        draw.line((100, y, 900, y), fill="black", width=3)
    draw.line((400, 1000, 900, 1000), fill="black", width=3)
    words = [
        Word("Наименование", 120, 950, 200, 25),
        Word("Стоимость, руб.", 470, 930, 300, 25),
        Word("Цена", 430, 1030, 100, 25),
        Word("Итого", 690, 1030, 100, 25),
        Word("Позиция А", 120, 1130, 180, 25),
        Word("1250", 430, 1130, 80, 25),
        Word("2500", 690, 1130, 80, 25),
    ]
    blocks, _ = reconstruct(words, image)
    assert len(blocks) == 1
    assert blocks[0]["kind"] == "table"
    assert blocks[0]["rows"] == [
        ["Наименование", "Стоимость, руб.", ""],
        ["", "Цена", "Итого"],
        ["Позиция А", "1250", "2500"],
    ]
    assert sorted(blocks[0]["merges"]) == [[0, 0, 1, 0], [0, 1, 0, 2]]


def test_failed_ocr_remains_visible_and_requires_acknowledgement(tmp_path, monkeypatch):
    from src.pdf_to_docx import service

    image = Image.new("RGB", (400, 400), "white")
    ImageDraw.Draw(image).rectangle((50, 50, 350, 350), fill="black")
    image.save(tmp_path / "source.pdf", resolution=200)
    monkeypatch.setattr(service, "prepare", lambda img: (img, [], {}))
    monkeypatch.setattr(service, "recognize", lambda *_: [])
    monkeypatch.setattr(service, "digest", lambda: "a" * 64)
    (tmp_path / "options.json").write_text(
        json.dumps({"pipeline_version": service.VERSION, "runtime_digest": service.digest()})
    )
    analyze(tmp_path)
    review = json.loads((tmp_path / "review.json").read_bytes())
    assert review["pages"][0]["status"] == "error"
    assert (tmp_path / "page-0001.png").exists()
    with pytest.raises(PdfReviewError):
        create_docx(tmp_path, review)
    review["pages"][0].update(checked=True, blocks=[{"kind": "paragraph", "text": "Исправлено оператором"}])
    assert texts(create_docx(tmp_path, review))[0] == ["Исправлено оператором"]


@pytest.mark.parametrize(
    "blocks",
    [[{"kind": "other"}], [{"kind": "table", "rows": []}], [{"kind": "table", "rows": [["x"], ["x", "y"]]}], None],
)
def test_invalid_corrected_structure(tmp_path, blocks):
    request = bound_review(tmp_path)
    request["pages"][0]["blocks"] = blocks
    with pytest.raises(PdfReviewError):
        create_docx(tmp_path, request)
