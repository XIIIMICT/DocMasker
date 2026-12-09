"""Bounded local cell OCR for words that cross verified table boundaries."""

import tempfile
import time
from dataclasses import replace
from pathlib import Path

import numpy as np
from PIL import Image

from src.pdf_ocr.limits import MAX_PAGE_PIXELS, OCR_PAGE_SECONDS
from src.pdf_ocr.tesseract import _ocr_batch
lazy from src.pdf_ocr.geometry import Word

from .ruled_tables import reconstruct_ruled


def refine_cells(words: list[Word], image: Image.Image, started: float) -> list[Word]:
    blocks = reconstruct_ruled(words, image, allow_crossing=True)
    boxes = [box for block in blocks or [] for box in block.get("refine_cells", [])]
    crossing = {tuple(box) for block in blocks or [] for box in block.get("refine_words", [])}
    if not boxes or len(boxes) > 32:
        return words
    replacement = []
    with tempfile.TemporaryDirectory(prefix="pdf-cell-review-") as temp:
        crops = []
        scales = []
        for left, top, right, bottom in boxes:
            remaining = OCR_PAGE_SECONDS - (time.monotonic() - started)
            if remaining <= 0 or right <= left or bottom <= top:
                return words
            crop = image.crop((left, top, right, bottom))
            scale = 2 if crop.width * crop.height * 4 <= MAX_PAGE_PIXELS else 1
            if scale > 1:
                crop = crop.resize((crop.width * scale, crop.height * scale), Image.Resampling.LANCZOS)
            crops.append(crop)
            scales.append(scale)
        remaining = OCR_PAGE_SECONDS - (time.monotonic() - started)
        if remaining <= 0:
            return words
        groups = _ocr_batch(crops, Path(temp), 6, remaining)
        for (left, top, _right, _bottom), crop, scale, recognized in zip(boxes, crops, scales, groups, strict=True):
            if not recognized and float((np.asarray(crop.convert("L")) < 150).mean()) > 0.003:
                return words
            replacement.extend(
                replace(w, x=w.x / scale + left, y=w.y / scale + top, width=w.width / scale, height=w.height / scale)
                for w in recognized
            )
    keep = [
        w
        for w in words
        if (w.x, w.y, w.width, w.height) not in crossing
        and not any(
            left - 3 <= w.center[0] <= right + 3 and top - 3 <= w.center[1] <= bottom + 3
            for left, top, right, bottom in boxes
        )
    ]
    return [*keep, *replacement]
