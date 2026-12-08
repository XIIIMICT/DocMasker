"""Canonical raster coordinates shared by recognition, review and export."""

from dataclasses import dataclass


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


def intersect(a: list[float], b: list[float]) -> float:
    return max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))


def iou(a: list[float], b: list[float]) -> float:
    overlap = intersect(a, b)
    return overlap / max(1, (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - overlap)
