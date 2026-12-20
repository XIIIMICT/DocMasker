"""OCR corrections and runtime identity stay bound to the reviewed scan."""

import json

import pytest
from PIL import Image

from src.pdf_ocr import runtime
from src.pdf_ocr.geometry import Word
from src.pdf_ocr.limits import PdfReviewError
from src.pdf_to_docx import corrections
from src.pdf_to_docx.service import sha


@pytest.fixture
def scan(tmp_path):
    (tmp_path / "source.pdf").write_bytes(b"synthetic")
    Image.new("RGB", (100, 80), "white").save(tmp_path / "page-0001.png")
    page = {"page": 1, "width": 100, "height": 80, "raster_sha256": sha(tmp_path / "page-0001.png"), "blocks": []}
    review = {"analysis_id": "bound", "source_sha256": sha(tmp_path / "source.pdf"), "pages": [page]}
    (tmp_path / "review.json").write_text(json.dumps(review), encoding="utf-8")
    request = {
        "analysis_id": "bound",
        "source_sha256": review["source_sha256"],
        "page": 1,
        "raster_sha256": page["raster_sha256"],
        "box": [0, 0, 50, 40],
    }
    return tmp_path, request


def test_reocr_is_source_bound_and_preserves_user_selection(scan, monkeypatch) -> None:
    folder, request = scan
    monkeypatch.setattr(corrections, "_ocr", lambda *_: [Word("строка", 4, 5, 25, 10, 90)])
    result = corrections.reocr(folder, request)
    assert result["text"] == "строка"
    assert result["box"] == [0, 0, 50, 40]
    with pytest.raises(PdfReviewError, match="pdf_invalid_region"):
        corrections.reocr(folder, {**request, "box": [0, 0, 101, 40]})
    with pytest.raises(PdfReviewError, match="pdf_stale_review"):
        corrections.reocr(folder, {**request, "raster_sha256": "other"})
    monkeypatch.setattr(corrections, "check_spelling", lambda value: {"issues": [], "text": value})
    assert corrections.spelling(folder, {**request, "text": "пример"})["text"] == "пример"


def test_rotation_creates_new_identity_even_if_ocr_fails(scan, monkeypatch) -> None:
    folder, request = scan
    monkeypatch.setattr(corrections, "recognize", lambda *_: (_ for _ in ()).throw(RuntimeError()))
    corrections.rotate(folder, {**request, "angle": 90})
    review = json.loads((folder / "review.json").read_bytes())
    assert review["analysis_id"] != request["analysis_id"]
    assert review["pages"][0]["status"] == "error"
    assert (review["pages"][0]["width"], review["pages"][0]["height"]) == (80, 100)
    with pytest.raises(PdfReviewError, match="pdf_stale_review"):
        corrections.reocr(folder, request)


def test_pdf_runtime_fingerprint_changes_with_actual_binary_and_weights(tmp_path, monkeypatch) -> None:
    binary = tmp_path / "tesseract"
    binary.write_bytes(b"synthetic executable")
    for language in ("rus", "eng"):
        (tmp_path / f"{language}.traineddata").write_bytes(language.encode())
    monkeypatch.setenv("TESSDATA_PREFIX", str(tmp_path))
    monkeypatch.setattr(runtime.shutil, "which", lambda _name: str(binary))
    first = runtime.fingerprint()
    (tmp_path / "rus.traineddata").write_bytes(b"different synthetic model")
    assert runtime.fingerprint() != first
    assert runtime.bind(first, "a", {"x": 1}) != runtime.bind(first, "b", {"x": 1})
