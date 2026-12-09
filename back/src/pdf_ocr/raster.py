"""Deterministic local raster preparation; no original PDF text is consumed."""

import csv
import io
import math
import os
import re
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

from src.native_environment import native_environment

from .limits import MAX_PAGE_PIXELS, PdfReviewError


def rotate(image: Image.Image, angle: float, boxes: list[list[float]]) -> tuple[Image.Image, list[list[float]]]:
    old_w, old_h = image.size
    a = math.radians(angle)
    if (
        math.ceil(abs(old_w * math.cos(a)) + abs(old_h * math.sin(a)))
        * math.ceil(abs(old_w * math.sin(a)) + abs(old_h * math.cos(a)))
        > MAX_PAGE_PIXELS
    ):
        msg = "pdf_pixel_limit"
        raise PdfReviewError(msg)
    result = image.rotate(angle, resample=Image.Resampling.BICUBIC, expand=True, fillcolor="white")
    radians = math.radians(angle)

    def point(x: float, y: float) -> tuple[float, float]:
        return (
            math.cos(radians) * (x - old_w / 2) + math.sin(radians) * (y - old_h / 2) + result.width / 2,
            -math.sin(radians) * (x - old_w / 2) + math.cos(radians) * (y - old_h / 2) + result.height / 2,
        )

    transformed = []
    for x1, y1, x2, y2 in boxes:
        corners = [point(x, y) for x, y in [(x1, y1), (x2, y1), (x1, y2), (x2, y2)]]
        transformed.append(
            [
                min(p[0] for p in corners),
                min(p[1] for p in corners),
                max(p[0] for p in corners),
                max(p[1] for p in corners),
            ]
        )
    return result, transformed


def _orientation_score(image: Image.Image, path: Path) -> float:
    probe = image.copy()
    probe.thumbnail((1200, 1200))
    probe.save(path)
    try:
        result = subprocess.run(  # noqa: S603 - fixed executable, server-generated raster path, no shell
            [
                os.getenv("TESSERACT_CMD", "tesseract"),
                str(path),
                "stdout",
                "-l",
                "rus+eng",
                "--psm",
                "6",
                "-c",
                "tessedit_create_tsv=1",
            ],
            capture_output=True,
            timeout=12,
            check=True,
            env=native_environment(),
        )
        rows = list(csv.DictReader(io.StringIO(result.stdout.decode()), delimiter="\t", quoting=csv.QUOTE_NONE))
        tokens = [r for r in rows if r["level"] == "5" and re.search(r"[а-яА-Я]{2}", r["text"])]
        return sum(max(0, float(r["conf"]) - 30) * min(len(r["text"]), 10) for r in tokens)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError):
        return 0


def prepare(image: Image.Image, boxes: list[list[float]] | None = None) -> tuple[Image.Image, list[list[float]], dict]:
    image = ImageOps.autocontrast(ImageOps.grayscale(image)).convert("RGB")
    boxes = boxes or []
    angle = 0
    with tempfile.TemporaryDirectory(prefix="pdf-osd-") as tmp:
        file = Path(tmp) / "page.png"
        image.save(file)
        args = [os.getenv("TESSERACT_CMD", "tesseract"), str(file), "stdout", "--psm", "0", "-l", "osd"]
        if os.getenv("TESSDATA_PREFIX"):
            args.extend(["--tessdata-dir", os.environ["TESSDATA_PREFIX"]])
        try:
            result = subprocess.run(  # noqa: S603 - fixed executable, server-generated raster path, no shell
                args, capture_output=True, timeout=15, check=False, env=native_environment()
            )
            match = re.search(rb"Rotate:\s*(\d+)", result.stdout)
            if match:
                angle = -int(match[1])
        except (OSError, subprocess.TimeoutExpired):
            pass
    if angle:
        image, boxes = rotate(image, angle, boxes)
    # OSD can confuse upside-down Cyrillic. Verify its 180-degree alternative
    # on the same downsampled raster for both compared engines.
    with tempfile.TemporaryDirectory(prefix="pdf-orientation-") as tmp:
        path = Path(tmp) / "orientation.png"
        score = _orientation_score(image, path)
        alternative = image.rotate(180)
        if _orientation_score(alternative, path) > max(score * 1.15, score + 200):
            image, boxes = rotate(image, 180, boxes)
            angle = (angle + 180) % 360
    thumbnail = ImageOps.grayscale(image)
    thumbnail.thumbnail((750, 1000))
    scores = []
    angles = [i / 2 for i in range(-6, 7)]
    for a in angles:
        ink = np.asarray(thumbnail.rotate(a, fillcolor=255)) < 160
        projection = ink.sum(axis=1)
        scores.append(float(np.square(np.diff(projection.astype(float))).sum()))
    skew = angles[max(range(len(scores)), key=scores.__getitem__)]
    # Avoid rotating an already straight page for a tiny noisy improvement.
    if scores[angles.index(skew)] < scores[angles.index(0)] * 1.08:
        skew = 0
    if skew:
        image, boxes = rotate(image, skew, boxes)
    return image, boxes, {"orientation_degrees": angle, "deskew_degrees": skew}
