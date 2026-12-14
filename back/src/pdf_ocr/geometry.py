"""Canonical raster coordinates shared by recognition, review and export."""

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class Word:
    text: str
    x: float
    y: float
    width: float
    height: float
    confidence: float = 0

    @property
    def center(self) -> tuple[float, float]:
        return self.x + self.width / 2, self.y + self.height / 2


def bounds(words: list[Word], padding: float = 2) -> list[float]:
    return [
        min(w.x for w in words) - padding,
        min(w.y for w in words) - padding,
        max(w.x + w.width for w in words) + padding,
        max(w.y + w.height for w in words) + padding,
    ]


def has_horizontal_rule(pixels: np.ndarray, left: float, top: float, right: float, bottom: float) -> bool:
    """Look for a horizontal rule across the local cell or token footprint."""
    padding = max(0.0, (32 - (right - left)) / 2)
    start = max(0, int(left - padding))
    end = min(pixels.shape[1], int(right + padding + 1))
    if end - start < 24:
        return False
    band = pixels[max(0, int(top)) : min(pixels.shape[0], int(bottom) + 1), start:end]
    return bool(band.size and ((band < 150).mean(axis=1) >= 0.8).any())


def row_boundary(pixels: np.ndarray, upper: list[Word], lower: list[Word], left: float, right: float) -> bool:
    """Keep adjacent rows separate even when a divider ends inside a wide column."""
    top = max(w.y + w.height for w in upper)
    bottom = min(w.y for w in lower)
    if bottom < top:
        return False
    start = max(left, min(w.x for w in upper + lower))
    end = min(right, max(w.x + w.width for w in upper + lower))
    return has_horizontal_rule(pixels, start, top, end, bottom)


def intersect(a: list[float], b: list[float]) -> float:
    return max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))


def iou(a: list[float], b: list[float]) -> float:
    overlap = intersect(a, b)
    return overlap / max(1, (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - overlap)
