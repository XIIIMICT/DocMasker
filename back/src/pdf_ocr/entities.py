"""Map the existing selected text detectors to canonical OCR pixel regions."""

import itertools
from statistics import median

import numpy as np
from PIL import Image

from src.masking.config import get_config
from src.masking.review_types import catalogue, scoped_masker, selected_types
from src.masking.rule_based import get_masker

from .geometry import Word, bounds, has_horizontal_rule, row_boundary
from .money import find_amounts, grid, rows


def type_catalogue() -> dict:
    result = dict(catalogue("docx"))
    result["format"] = "pdf"
    result["limitations"] = [
        "OCR может ошибаться и пропускать данные. Проверяйте все страницы.",
        "По умолчанию PDF необратим. Отдельные пиксельные ключи доступны только при явном выборе обратимого экспорта.",
    ]
    return result


def validate_types(value: object) -> tuple[str, ...]:
    return selected_types("docx", value)


def filter_table_spanning_words(words: list[Word], image: Image.Image) -> tuple[list[Word], list[Word]]:
    """Separate OCR tokens whose oversized boxes cross a visible table rule."""
    if not words:
        return words, []
    pixels = np.asarray(image.convert("L"))
    typical = median(word.height for word in words)
    kept = []
    discarded = []
    for word in words:
        margin = word.height * 0.15
        if word.height >= typical * 1.8 and has_horizontal_rule(
            pixels, word.x, word.y + margin, word.x + word.width, word.y + word.height - margin
        ):
            discarded.append(word)
        else:
            kept.append(word)
    return kept, discarded


def _blocks(words: list[Word], image: Image.Image) -> list[list[Word]]:
    """Keep neighboring columns and horizontally ruled cells independent."""
    dividers, _ = grid(image)
    pixels = np.asarray(image.convert("L"))
    groups: list[tuple[tuple[float, float], list[Word]]] = []
    for line in rows(words):
        y = int(median(w.center[1] for w in line))
        h = max(6, int(median(w.height for w in line)))
        active = []
        for x in dividers:
            region = pixels[max(0, y - h) : min(image.height, y + h), max(0, int(x) - 8) : min(image.width, int(x) + 9)]
            if region.size and (region.min(axis=1) < 150).mean() > 0.75:
                active.append(x)
        edges = [0, *active, image.width]
        for left, right in itertools.pairwise(edges):
            segment = [w for w in line if left <= w.center[0] < right]
            if not segment:
                continue
            previous = next((g for key, g in reversed(groups[-20:]) if key == (left, right)), None)
            if (
                previous
                and len(previous) < 2000
                and min(w.y for w in segment) - max(w.y + w.height for w in previous) < h * 1.1
                and not row_boundary(pixels, previous, segment, left + 3, right - 3)
            ):
                previous.extend(segment)
            else:
                groups.append(((left, right), segment))
    return [group for _, group in groups]


def find_entities(words: list[Word], image: Image.Image, labels: tuple[str, ...]) -> list[dict]:
    titles = dict(get_config().labels.entries)
    found = find_amounts(words, image) if "amount" in labels else []
    for item in found:
        item.update(label="amount", label_title=titles["amount"])
    selected = tuple(label for label in labels if label != "amount")
    if not selected:
        return found
    detector = scoped_masker(get_masker(), selected)
    for block_index, block in enumerate(_blocks(words, image)):
        text = ""
        spans = []
        for line in rows(block):
            if text:
                # Preserve the visual break without creating a Natasha paragraph:
                # wrapped names stay whole, numeric identifier gaps cannot cross it.
                text += "\u2028"
            for index, word in enumerate(line):
                if index:
                    text += " "
                start = len(text)
                text += word.text
                spans.append((start, len(text), word))
        for entity in detector.detect(text, prefilter=True, include_amounts=False):
            if entity.label not in selected:
                continue
            hit = [word for start, end, word in spans if start < entity.end and entity.start < end]
            if not hit:
                continue
            found.append(
                {
                    "label": entity.label,
                    "label_title": titles[entity.label],
                    "text": text[entity.start : entity.end],
                    "source_block": block_index,
                    "start": entity.start,
                    "end": entity.end,
                    "box": bounds(hit),
                    "regions": [bounds(line) for line in rows(hit)],
                    "decision": "pending",
                    "reason": "Правила распознавания выбранного типа",
                    "warnings": ["Проверьте распознанный текст и область по скану."],
                    "value": None,
                    "currency": None,
                    "role": "entity",
                    "dictionary_match": entity.dictionary_match,
                    "checksum_valid": entity.checksum_valid,
                }
            )
    return sorted(found, key=lambda c: (c["box"][1], c["box"][0]))
