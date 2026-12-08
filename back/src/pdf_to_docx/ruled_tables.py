"""Bounded ruled-grid reconstruction with rectangular header merges."""

from bisect import bisect_right
from statistics import median

import numpy as np
from PIL import Image

from src.pdf_ocr.money import rows
lazy from src.pdf_ocr.geometry import Word


def _coordinates(pixels: np.ndarray, length: int, axis: int) -> list[int]:
    if pixels.shape[axis] < length:
        return []
    pad = [(0, 0), (0, 0)]
    pad[axis] = (1, 0)
    sums = np.pad(np.cumsum(pixels, axis=axis, dtype=np.int32), pad)
    counts = sums[length:] - sums[:-length] if axis == 0 else sums[:, length:] - sums[:, :-length]
    hits = np.flatnonzero((counts >= length * 0.97).any(axis=axis)).tolist()
    groups: list[list[int]] = []
    for position in hits:
        if groups and position - groups[-1][-1] <= 3:
            groups[-1].append(position)
        else:
            groups.append([position])
    return [round(sum(group) / len(group)) for group in groups]


def _fraction(pixels: np.ndarray, a: int, b: int, at: int, axis: int) -> float:
    a = max(0, min(pixels.shape[axis], a))
    b = max(a, min(pixels.shape[axis], b))
    strip = (
        pixels[max(0, a) : b, max(0, at - 2) : at + 3] if axis == 0 else pixels[max(0, at - 2) : at + 3, max(0, a) : b]
    )
    return float(strip.any(axis=1 - axis).mean()) if strip.size else 0


def reconstruct_ruled(words: list[Word], image: Image.Image, *, allow_crossing: bool = False) -> list[dict] | None:
    """Require connected outer rules and complete or absent inner separators."""
    pixels = np.asarray(image.convert("L")) < 130
    height = max(16, int(median(w.height for w in words))) if words else 16
    xs = _coordinates(pixels, max(32, height * 2), 0)
    ys = _coordinates(pixels, max(40, min(160, height * 3)), 1)
    if not 2 <= len(xs) <= 64 or not 2 <= len(ys) <= 200:
        return None
    intersections = {
        (x, y)
        for x in xs
        for y in ys
        if max(_fraction(pixels, y - height, y, x, 0), _fraction(pixels, y, y + height, x, 0)) > 0.8
        and max(_fraction(pixels, x - height, x, y, 1), _fraction(pixels, x, x + height, y, 1)) > 0.8
    }
    xs = [x for x in xs if sum((x, y) in intersections for y in ys) >= 2]
    ys = [y for y in ys if sum((x, y) in intersections for x in xs) >= 2]
    if not 2 <= len(xs) <= 16 or not 2 <= len(ys) <= 101:
        return None
    if any(_fraction(pixels, ys[0] + 3, ys[-1] - 3, x, 0) < 0.95 for x in (xs[0], xs[-1])) or any(
        _fraction(pixels, xs[0] + 3, xs[-1] - 3, y, 1) < 0.95 for y in (ys[0], ys[-1])
    ):
        return None
    clean = pixels.copy()
    for word in words:
        clean[max(0, int(word.y)) : int(word.y + word.height), max(0, int(word.x)) : int(word.x + word.width)] = False
    nr, nc = len(ys) - 1, len(xs) - 1
    parents = list(range(nr * nc))

    def owner(value: int) -> int:
        while value != parents[value]:
            parents[value] = parents[parents[value]]
            value = parents[value]
        return value

    def separator(a: int, b: int, at: int, axis: int) -> bool | None:
        if _fraction(pixels, a + 3, b - 3, at, axis) > 0.92:
            return True
        if _fraction(clean, a + 3, b - 3, at, axis) < 0.1:
            return False
        strip = (
            pixels[max(0, a + 3) : b - 3, max(0, at - 2) : at + 3]
            if axis == 0
            else pixels[max(0, at - 2) : at + 3, max(0, a + 3) : b - 3]
        )
        marks = strip.any(axis=1 - axis)
        ends = np.flatnonzero(np.diff(np.r_[False, marks, False]))
        longest = max((ends[1::2] - ends[::2]).tolist(), default=0)
        # Unrecognized glyph strokes in a merged heading are not cell rules.
        # A substantial interrupted rule remains ambiguous, never a merge.
        if longest <= min(height * 1.3, max(0, b - a - 6) * 0.65):
            return False
        return None

    for row in range(nr):
        for col in range(nc):
            here = row * nc + col
            if col + 1 < nc:
                boundary = separator(ys[row], ys[row + 1], xs[col + 1], 0)
                if boundary is None:
                    return None
                if not boundary:
                    parents[owner(here + 1)] = owner(here)
            if row + 1 < nr:
                boundary = separator(xs[col], xs[col + 1], ys[row + 1], 1)
                if boundary is None:
                    return None
                if not boundary:
                    parents[owner(here + nc)] = owner(here)
    groups: dict[int, list[tuple[int, int]]] = {}
    for row in range(nr):
        for col in range(nc):
            groups.setdefault(owner(row * nc + col), []).append((row, col))
    areas = {}
    merges = []
    for key, cells in groups.items():
        a, b = min(r for r, _ in cells), min(c for _, c in cells)
        c, d = max(r for r, _ in cells), max(c for _, c in cells)
        if len(cells) != (c - a + 1) * (d - b + 1):
            return None
        areas[key] = (a, b, c, d)
        if len(cells) > 1:
            merges.append([a, b, c, d])
    content: dict[int, list[Word]] = {key: [] for key in groups}
    outside = []
    refine = set()
    crossing = []
    for word in words:
        x, y = word.center
        if xs[0] < x < xs[-1] and ys[0] < y < ys[-1]:
            row, col = bisect_right(ys, y) - 1, bisect_right(xs, x) - 1
            key = owner(row * nc + col)
            a, b, c, d = areas[key]
            if (
                word.x < xs[b] - 3
                or word.x + word.width > xs[d + 1] + 3
                or word.y < ys[a] - 3
                or word.y + word.height > ys[c + 1] + 3
            ):
                if not allow_crossing:
                    return None
                crossing.append([word.x, word.y, word.width, word.height])
                for aa, bb, cc, dd in areas.values():
                    if (
                        word.x < xs[dd + 1]
                        and word.x + word.width > xs[bb]
                        and word.y < ys[cc + 1]
                        and word.y + word.height > ys[aa]
                    ):
                        refine.add((xs[bb] + 3, ys[aa] + 3, xs[dd + 1] - 3, ys[cc + 1] - 3))
            content[key].append(word)
        else:
            if ys[0] < y < ys[-1]:
                return None
            outside.append(word)
    values = [["" for _ in range(nc)] for _ in range(nr)]
    for key, cell_words in content.items():
        a, b, _, _ = areas[key]
        values[a][b] = "\n".join(" ".join(w.text for w in line) for line in rows(cell_words))
    table: dict = {"kind": "table", "rows": values, "source_box": [xs[0], ys[0], xs[-1], ys[-1]]}
    if merges:
        table["merges"] = merges
    if refine:
        table["refine_cells"] = sorted(refine)
        table["refine_words"] = crossing
    before = [
        {"kind": "paragraph", "text": " ".join(w.text for w in line)}
        for line in rows(outside)
        if line[0].center[1] < ys[0]
    ]
    after = [
        {"kind": "paragraph", "text": " ".join(w.text for w in line)}
        for line in rows(outside)
        if line[0].center[1] >= ys[-1]
    ]
    return [*before, table, *after]
