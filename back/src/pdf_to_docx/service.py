"""Bounded-child recognition and exact source-bound corrected DOCX creation."""

import hashlib
import json
import math
import time
from pathlib import Path

import numpy as np
import pypdfium2 as pdfium
from docx import Document

from src.pdf_ocr.fonts import configure_linux_fonts
from src.pdf_ocr.limits import DPI, MAX_ARTIFACT_BYTES, MAX_PAGE_PIXELS, MAX_PAGES, PdfReviewError
from src.pdf_ocr.raster import prepare
from src.pdf_ocr.runtime import digest
from src.pdf_ocr.tesseract import recognize

from .layout import reconstruct
from .provenance import word_snapshot
from .refine import refine_cells

VERSION = "pdf-to-docx-v6"
MAX_EDIT_BYTES = 2 * 1024**2
MAX_REVIEW_BYTES = 16 * 1024**2


def sha(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def analyze(folder: Path) -> None:
    source = folder / "source.pdf"
    source_hash = sha(source)
    runtime = digest()
    options = json.loads((folder / "options.json").read_bytes())
    if options.get("pipeline_version") != VERSION or options.get("runtime_digest") != runtime:
        msg = "pdf_runtime_changed"
        raise PdfReviewError(msg)
    identity = hashlib.sha256(f"{source_hash}:{VERSION}:{runtime}".encode()).hexdigest()
    pages = []
    configure_linux_fonts()
    with pdfium.PdfDocument(source) as document:
        if not 1 <= len(document) <= MAX_PAGES:
            msg = "pdf_page_limit"
            raise PdfReviewError(msg)
        for index in range(len(document)):
            page = document[index]
            try:
                width, height = page.get_size()
                scale = DPI / 72
                if (
                    not all(math.isfinite(v) and v > 0 for v in (width, height))
                    or math.ceil(width * scale) * math.ceil(height * scale) > MAX_PAGE_PIXELS
                ):
                    msg = "pdf_pixel_limit"
                    raise PdfReviewError(msg)
                bitmap = page.render(scale=scale, may_draw_forms=False)
                try:
                    image, _, transform = prepare(bitmap.to_pil().convert("RGB"))
                finally:
                    bitmap.close()
            finally:
                page.close()
            try:
                raster = folder / f"page-{index + 1:04d}.png"
                image.save(raster)
                blocks, warnings, state = [], [], "ready"
                original_words, words = [], []
                try:
                    started = time.monotonic()
                    words = recognize(image, raster)
                    original_words = words
                    if not words and float((np.asarray(image.convert("L")) < 180).mean()) > 0.0005:
                        msg = "pdf_unreadable_page"
                        raise PdfReviewError(msg)  # noqa: TRY301 - page-local failure must remain unchecked
                    words = refine_cells(words, image, started)
                    blocks, warnings = reconstruct(words, image, include_sources=True)
                except Exception:  # noqa: BLE001 - page stays visibly unchecked, native errors are private
                    state = "error"
                    warnings = [
                        "Распознавание не удалось. Введите текст по скану и явно подтвердите проверку страницы."
                    ]
                pages.append(
                    {
                        "page": index + 1,
                        "width": image.width,
                        "height": image.height,
                        "raster_sha256": sha(raster),
                        "status": state,
                        "blocks": blocks,
                        "warnings": warnings,
                        "transform": transform,
                        "words": word_snapshot(words, original_words),
                        "original_words": word_snapshot(original_words, []),
                    }
                )
                if sum(p.stat().st_size for p in folder.iterdir() if p.is_file()) > MAX_ARTIFACT_BYTES:
                    msg = "pdf_artifact_limit"
                    raise PdfReviewError(msg)
            finally:
                image.close()
            (folder / "progress").write_text(str(round((index + 1) / len(document) * 90)))
    payload = {
        "analysis_id": identity,
        "source_sha256": source_hash,
        "version": VERSION,
        "runtime_digest": runtime,
        "pages": pages,
    }
    encoded = json.dumps(payload, ensure_ascii=False).encode()
    if len(encoded) > MAX_REVIEW_BYTES:
        msg = "pdf_edit_limit"
        raise PdfReviewError(msg)
    (folder / "review.json").write_bytes(encoded)


def corrected_pages(folder: Path, request: dict) -> list[dict]:
    """Validate the same immutable recognition source for both output builders."""
    review = json.loads((folder / "review.json").read_bytes())
    if (
        request.get("analysis_id") != review["analysis_id"]
        or request.get("source_sha256") != review["source_sha256"]
        or sha(folder / "source.pdf") != review["source_sha256"]
    ):
        msg = "pdf_stale_review"
        raise PdfReviewError(msg)
    pages = request.get("pages")
    if not isinstance(pages, list) or len(pages) != len(review["pages"]):
        msg = "pdf_invalid_pages"
        raise PdfReviewError(msg)
    for original, corrected in zip(review["pages"], pages, strict=True):
        if (
            not isinstance(corrected, dict)
            or corrected.get("page") != original["page"]
            or corrected.get("raster_sha256") != original["raster_sha256"]
            or corrected.get("checked") is not True
        ):
            msg = "pdf_page_unreviewed"
            raise PdfReviewError(msg)
        blocks = corrected.get("blocks")
        if not isinstance(blocks, list) or len(blocks) > 5000:
            msg = "pdf_invalid_blocks"
            raise PdfReviewError(msg)
        for block in blocks:
            if not isinstance(block, dict):
                msg = "pdf_invalid_blocks"
                raise PdfReviewError(msg)
            if block.get("kind") == "paragraph" and isinstance(block.get("text"), str):
                continue
            if block.get("kind") != "table":
                msg = "pdf_invalid_blocks"
                raise PdfReviewError(msg)
            table_rows = block.get("rows")
            if (
                not isinstance(table_rows, list)
                or not 1 <= len(table_rows) <= 100
                or not isinstance(table_rows[0], list)
                or not 1 <= len(table_rows[0]) <= 15
            ):
                msg = "pdf_invalid_table"
                raise PdfReviewError(msg)
            if any(
                not isinstance(row, list)
                or len(row) != len(table_rows[0])
                or any(not isinstance(cell, str) for cell in row)
                for row in table_rows
            ):
                msg = "pdf_invalid_table"
                raise PdfReviewError(msg)
            validated_merges(block)
    return pages


def validated_merges(block: dict) -> list[list[int]]:
    """Reject overlapping, out-of-bounds or content-hiding table merges."""
    merges = block.get("merges", [])
    values = block["rows"]
    msg = "pdf_invalid_table"
    if not isinstance(merges, list) or len(merges) > 1500:
        raise PdfReviewError(msg)
    occupied = set()
    for area in merges:
        if not isinstance(area, list) or len(area) != 4 or any(type(n) is not int for n in area):
            raise PdfReviewError(msg)
        a, b, c, d = area
        if not 0 <= a <= c < len(values) or not 0 <= b <= d < len(values[0]) or (a == c and b == d):
            raise PdfReviewError(msg)
        for row in range(a, c + 1):
            for col in range(b, d + 1):
                if (row, col) in occupied or ((row, col) != (a, b) and values[row][col]):
                    raise PdfReviewError(msg)
                occupied.add((row, col))
    return merges


def create_docx(folder: Path, request: dict) -> bytes:
    import io  # noqa: PLC0415

    pages = corrected_pages(folder, request)
    document = Document()
    for index, page in enumerate(pages):
        if index:
            document.add_page_break()
        for block in page["blocks"]:
            if block["kind"] == "paragraph":
                document.add_paragraph(block["text"])
            else:
                table_rows = block["rows"]
                table = document.add_table(rows=len(table_rows), cols=len(table_rows[0]))
                table.style = "Table Grid"
                for row_index, row in enumerate(table_rows):
                    for col_index, text in enumerate(row):
                        table.cell(row_index, col_index).text = text
                for a, b, c, d in validated_merges(block):
                    table.cell(a, b).merge(table.cell(c, d))
    stream = io.BytesIO()
    document.save(stream)
    return stream.getvalue()
