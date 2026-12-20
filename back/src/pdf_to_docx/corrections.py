"""Confined, source-bound recognition helpers for an editable PDF review."""

import hashlib
import json
import time
from pathlib import Path
from typing import Any

from PIL import Image

from src.pdf_ocr.limits import MAX_ARTIFACT_BYTES, MAX_PAGE_PIXELS, OCR_PAGE_SECONDS, PdfReviewError
from src.pdf_ocr.money import rows
from src.pdf_ocr.tesseract import _ocr, recognize

from .layout import reconstruct
from .provenance import word_snapshot
from .refine import refine_cells
from .service import MAX_REVIEW_BYTES, sha
from .spelling import MAX_TEXT, check_spelling


def _review(folder: Path, request: dict[str, Any]) -> dict[str, Any]:
    review = json.loads((folder / "review.json").read_bytes())
    if (
        request.get("analysis_id") != review.get("analysis_id")
        or request.get("source_sha256") != review.get("source_sha256")
        or sha(folder / "source.pdf") != review.get("source_sha256")
    ):
        msg = "pdf_stale_review"
        raise PdfReviewError(msg)
    return review


def _page(folder: Path, request: dict[str, Any], review: dict[str, Any]) -> tuple[dict[str, Any], Path]:
    number = request.get("page")
    if type(number) is not int:
        msg = "pdf_invalid_pages"
        raise PdfReviewError(msg)
    page = next((item for item in review["pages"] if item["page"] == number), None)
    if page is None or request.get("raster_sha256") != page.get("raster_sha256"):
        msg = "pdf_stale_review"
        raise PdfReviewError(msg)
    path = folder / f"page-{number:04d}.png"
    if sha(path) != page["raster_sha256"]:
        msg = "pdf_stale_review"
        raise PdfReviewError(msg)
    return page, path


def spelling(folder: Path, request: dict[str, Any]) -> dict[str, Any]:
    _review(folder, request)
    value = request.get("text")
    if not isinstance(value, str) or len(value) > MAX_TEXT:
        msg = "pdf_edit_limit"
        raise PdfReviewError(msg)
    return check_spelling(value)


def reocr(folder: Path, request: dict[str, Any]) -> dict[str, Any]:
    review = _review(folder, request)
    page, raster = _page(folder, request, review)
    box = request.get("box")
    if not isinstance(box, list) or len(box) != 4 or any(type(value) is not int for value in box):
        msg = "pdf_invalid_region"
        raise PdfReviewError(msg)
    left, top, right, bottom = box
    if not (0 <= left < right <= page["width"] and 0 <= top < bottom <= page["height"]):
        msg = "pdf_invalid_region"
        raise PdfReviewError(msg)
    if (right - left) * (bottom - top) > MAX_PAGE_PIXELS:
        msg = "pdf_pixel_limit"
        raise PdfReviewError(msg)
    with Image.open(raster) as source:
        if source.size != (page["width"], page["height"]):
            msg = "pdf_stale_review"
            raise PdfReviewError(msg)
        with source.crop(box).convert("RGB") as crop:
            words = _ocr(crop, folder / "region.png", 6, OCR_PAGE_SECONDS)
    text = "\n".join(" ".join(word.text for word in line) for line in rows(words))
    if len(text) > MAX_TEXT:
        msg = "pdf_edit_limit"
        raise PdfReviewError(msg)
    return {
        "analysis_id": review["analysis_id"],
        "page": page["page"],
        "raster_sha256": page["raster_sha256"],
        "box": box,
        "text": text,
    }


def rotate(folder: Path, request: dict[str, Any]) -> None:
    review = _review(folder, request)
    page, raster = _page(folder, request, review)
    if request.get("angle") not in {90, 180, 270}:
        msg = "pdf_invalid_rotation"
        raise PdfReviewError(msg)
    with Image.open(raster) as source:
        if source.size != (page["width"], page["height"]):
            msg = "pdf_stale_review"
            raise PdfReviewError(msg)
        with source.convert("RGB").rotate(-request["angle"], expand=True) as image:
            image.save(raster)
            blocks, warnings, state, original_words, words = [], [], "ready", [], []
            try:
                started = time.monotonic()
                original_words = recognize(image, raster)
                words = refine_cells(original_words, image, started)
                blocks, warnings = reconstruct(words, image, include_sources=True)
            except Exception:  # noqa: BLE001 - native details must not leave the handler
                state = "error"
                warnings = ["Распознавание не удалось. Введите текст по скану и подтвердите страницу."]
            page.update(
                {
                    "width": image.width,
                    "height": image.height,
                    "raster_sha256": sha(raster),
                    "status": state,
                    "blocks": blocks,
                    "warnings": warnings,
                    "words": word_snapshot(words, original_words),
                    "original_words": word_snapshot(original_words, []),
                }
            )
    review["analysis_id"] = hashlib.sha256(
        f"{review['analysis_id']}:{page['page']}:{page['raster_sha256']}".encode()
    ).hexdigest()
    encoded = json.dumps(review, ensure_ascii=False).encode()
    if (
        len(encoded) > MAX_REVIEW_BYTES
        or sum(path.stat().st_size for path in folder.glob("page-*.png")) > MAX_ARTIFACT_BYTES
    ):
        msg = "pdf_artifact_limit"
        raise PdfReviewError(msg)
    (folder / "review.json").write_bytes(encoded)
