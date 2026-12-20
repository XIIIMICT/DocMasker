"""Conservative full ruled-grid reconstruction; ambiguous layouts stay editable lines."""

import numpy as np
from PIL import Image

from src.pdf_ocr.money import rows
lazy from src.pdf_ocr.geometry import Word

from .provenance import attach_paragraphs, paragraph
from .ruled_tables import reconstruct_ruled


def _lines(values: np.ndarray) -> list[int]:
    groups: list[list[int]] = []
    for position in np.flatnonzero(values).tolist():
        if groups and position - groups[-1][-1] <= 2:
            groups[-1].append(position)
        else:
            groups.append([position])
    return [round(sum(group) / len(group)) for group in groups]


def reconstruct(
    words: list[Word], image: Image.Image, *, include_sources: bool = False
) -> tuple[list[dict], list[str]]:
    """Accept only one complete rectangular grid with no crossing word boxes."""
    pixels = np.asarray(image.convert("L")) < 130
    xs = _lines(pixels.sum(axis=0) > image.height * 0.25)
    ys = _lines(pixels.sum(axis=1) > image.width * 0.4)
    warnings = []
    if 2 <= len(xs) <= 16 and 2 <= len(ys) <= 100:
        complete = all(pixels[max(0, y - 2) : y + 3, xs[0] : xs[-1]].mean(axis=0).max() > 0 for y in ys)
        complete = complete and all(pixels[ys[0] : ys[-1], max(0, x - 2) : x + 3].any(axis=1).mean() > 0.97 for x in xs)
        complete = complete and all(pixels[max(0, y - 2) : y + 3, xs[0] : xs[-1]].any(axis=0).mean() > 0.97 for y in ys)
        cells = [[[] for _ in xs[1:]] for _ in ys[1:]]
        outside = []
        for word in words:
            cx, cy = word.center
            if xs[0] < cx < xs[-1] and ys[0] < cy < ys[-1]:
                col = next((i for i in range(len(xs) - 1) if xs[i] < cx < xs[i + 1]), None)
                row = next((i for i in range(len(ys) - 1) if ys[i] < cy < ys[i + 1]), None)
                if col is None or row is None:
                    # A center on a separator has no proven cell; retain it in the fallback.
                    complete = False
                    continue
                if (
                    word.x < xs[col] - 3
                    or word.x + word.width > xs[col + 1] + 3
                    or word.y < ys[row] - 3
                    or word.y + word.height > ys[row + 1] + 3
                ):
                    complete = False
                cells[row][col].append(word)
            else:
                outside.append(word)
                if ys[0] < cy < ys[-1]:
                    complete = False
        if complete:
            blocks: list[dict] = [
                {"kind": "paragraph", "text": " ".join(w.text for w in line)}
                for line in rows(outside)
                if line[0].center[1] < ys[0]
            ]
            blocks.append(
                {
                    "kind": "table",
                    "source_box": [xs[0], ys[0], xs[-1], ys[-1]],
                    "rows": [
                        ["\n".join(" ".join(w.text for w in line) for line in rows(cell)) for cell in row]
                        for row in cells
                    ],
                }
            )
            blocks.extend(
                {"kind": "paragraph", "text": " ".join(w.text for w in line)}
                for line in rows(outside)
                if line[0].center[1] >= ys[-1]
            )
            if include_sources:
                indices = {id(word): index for index, word in enumerate(words)}
                table = next(block for block in blocks if block["kind"] == "table")
                table["source_cells"] = [
                    {
                        "row": row,
                        "column": col,
                        "box": [xs[col], ys[row], xs[col + 1], ys[row + 1]],
                        "word_ids": [indices[id(word)] for word in cell],
                        "status": "mapped",
                    }
                    for row, values in enumerate(cells)
                    for col, cell in enumerate(values)
                ]
                attach_paragraphs(blocks, words)
            return blocks, warnings
    ruled = reconstruct_ruled(words, image, include_sources=include_sources)
    if ruled is not None:
        return (attach_paragraphs(ruled, words) if include_sources else ruled), []
    if xs or ys:
        warnings.append(
            "Структура таблицы неоднозначна: строки оставлены текстом. Проверьте столбцы, числа и роли по скану."
        )
    warnings.append("Порядок строк сверху вниз, слева направо. Сложные колонки и оформление требуют ручной проверки.")
    if include_sources:
        indices = {id(word): index for index, word in enumerate(words)}
        return [paragraph(line, indices, uncertain=bool(xs or ys)) for line in rows(words)], warnings
    return [{"kind": "paragraph", "text": " ".join(w.text for w in line)} for line in rows(words)], warnings
