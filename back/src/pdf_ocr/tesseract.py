"""Offline TSV word geometry; never consume an existing PDF text layer."""

import csv
import io
import itertools
import os
import re
import subprocess
import tempfile
import time
from dataclasses import replace
from pathlib import Path
from statistics import median

import numpy as np
from PIL import Image

from src.native_environment import native_environment

from .geometry import Word
from .limits import MAX_PAGE_PIXELS, OCR_PAGE_SECONDS


def _run_ocr(path: Path, psm: int, timeout: float) -> bytes:
    result = subprocess.run(  # noqa: S603 - fixed executable, no shell; path is server-generated
        [
            os.getenv("TESSERACT_CMD", "tesseract"),
            str(path),
            "stdout",
            "-l",
            "rus+eng",
            "--psm",
            str(psm),
            "-c",
            "tessedit_create_tsv=1",
        ],
        capture_output=True,
        check=True,
        timeout=timeout,
        env=native_environment(),
    )
    return result.stdout


def _word(row: dict[str, str]) -> Word:
    return Word(
        row["text"],
        float(row["left"]),
        float(row["top"]),
        float(row["width"]),
        float(row["height"]),
        float(row["conf"]),
    )


def _ocr(image: Image.Image, path: Path, psm: int, timeout: float) -> list[Word]:
    image.save(path)
    result = _run_ocr(path, psm, timeout)
    return [
        _word(row)
        for row in csv.DictReader(io.StringIO(result.decode("utf-8")), delimiter="\t", quoting=csv.QUOTE_NONE)
        if row["level"] == "5" and row["text"].strip()
    ]


def _ocr_batch(images: list[Image.Image], folder: Path, psm: int, timeout: float) -> list[list[Word]]:
    """Use Tesseract's image-list input; TSV page numbers retain exact crop identity."""
    if not images:
        return []
    if (
        len(images) > 64
        or any(image.width * image.height > MAX_PAGE_PIXELS for image in images)
        or sum(image.width * image.height for image in images) > MAX_PAGE_PIXELS * 4
    ):
        msg = "Invalid OCR batch size"
        raise ValueError(msg)
    started = time.monotonic()
    paths = []
    for index, image in enumerate(images):
        path = folder / f"crop-{index:04d}.png"
        image.save(path)
        paths.append(str(path.resolve()))
    listing = folder / "images.txt"
    listing.write_text("\n".join(paths) + "\n")
    remaining = timeout - (time.monotonic() - started)
    if remaining <= 0:
        msg = "tesseract"
        raise subprocess.TimeoutExpired(msg, timeout)
    result = _run_ocr(listing, psm, remaining)
    groups: list[list[Word]] = [[] for _ in images]
    for row in csv.DictReader(io.StringIO(result.decode("utf-8")), delimiter="\t", quoting=csv.QUOTE_NONE):
        if row["level"] != "5" or not row["text"].strip():
            continue
        index = int(row["page_num"]) - 1
        if not 0 <= index < len(images):
            msg = "Invalid OCR batch page"
            raise ValueError(msg)
        groups[index].append(_word(row))
    return groups


def recognize(image: Image.Image, path: Path) -> list[Word]:
    """Use page layout, then bounded local column OCR for ruled tables."""
    from .money import grid  # noqa: PLC0415 - avoid loading layout code in orientation probes

    started = time.monotonic()
    words = _ocr(image, path, 3, OCR_PAGE_SECONDS)
    dividers, _ = grid(image)
    if not 3 <= len(dividers) <= 12:
        return words
    gray = np.asarray(image.convert("L"))
    with tempfile.TemporaryDirectory(prefix="pdf-columns-") as temp:
        for number, (left, right) in enumerate(itertools.pairwise(dividers)):
            if number >= 8 or not 65 < right - left < image.width * 0.8:
                continue
            a = max(0, int(left))
            b = min(image.width - 1, int(right))
            hits = (gray[:, max(0, a - 6) : a + 7].min(axis=1) < 150) & (
                gray[:, max(0, b - 6) : b + 7].min(axis=1) < 150
            )
            ys = np.flatnonzero(hits)
            groups = []
            for y in ys:
                if groups and y - groups[-1][-1] <= 15:
                    groups[-1].append(int(y))
                else:
                    groups.append([int(y)])
            for group in groups:
                top, bottom = group[0], group[-1]
                if bottom - top < 100:
                    continue
                original = [w for w in words if left < w.center[0] < right and top < w.center[1] < bottom]
                if len(original) < 4 or not (
                    median(w.height for w in original) < 22 or (right - left > 600 and len(original) > 40)
                ):
                    continue
                crop = image.crop((a + 4, top + 3, b - 3, bottom - 2))
                if crop.width * crop.height * 4 > 10_000_000:
                    continue
                crop = crop.resize((crop.width * 2, crop.height * 2), Image.Resampling.LANCZOS)
                remaining = OCR_PAGE_SECONDS - (time.monotonic() - started)
                if remaining <= 0:
                    msg = "tesseract"
                    raise subprocess.TimeoutExpired(msg, OCR_PAGE_SECONDS)
                recognized = _ocr(crop, Path(temp) / f"column-{number}.png", 6, remaining)
                if len(recognized) >= len(original) * 0.7:
                    words = [w for w in words if w not in original]
                    words.extend(
                        replace(w, x=w.x / 2 + a + 4, y=w.y / 2 + top + 3, width=w.width / 2, height=w.height / 2)
                        for w in recognized
                    )
    # Tiny low-confidence table numbers need a line crop, not a page-scale
    # guess. Bound retries and retain the page's original pixel coordinates.
    targets = sorted(
        [
            w
            for w in words
            if w.height < 16 and w.confidence < 70 and len(w.text) >= 3 and re.fullmatch(r"[\d.,+\-\[\]{}| ]+", w.text)
        ],
        key=lambda w: -w.y,
    )[:64]
    with tempfile.TemporaryDirectory(prefix="pdf-numbers-") as temp:
        crops = []
        origins = []
        for word in targets:
            left = max(0, int(word.x) - 10)
            top = max(0, int(word.y) - 3)
            right = min(image.width, int(word.x + word.width) + 10)
            bottom = min(image.height, int(word.y + word.height) + 3)
            crop = image.crop((left, top, right, bottom))
            crop = crop.resize((crop.width * 4, crop.height * 4), Image.Resampling.LANCZOS)
            crops.append(crop)
            origins.append((word, left, top))
        remaining = OCR_PAGE_SECONDS - (time.monotonic() - started)
        if crops and remaining <= 0:
            msg = "tesseract"
            raise subprocess.TimeoutExpired(msg, OCR_PAGE_SECONDS)
        groups = _ocr_batch(crops, Path(temp), 7, remaining)
        for (word, left, top), refined in zip(origins, groups, strict=True):
            if refined and all(re.fullmatch(r"[\d.,+\-\[\]{}| ]+", w.text) for w in refined):
                words.remove(word)
                words.extend(
                    replace(w, x=w.x / 4 + left, y=w.y / 4 + top, width=w.width / 4, height=w.height / 4)
                    for w in refined
                )
    return words
