"""Coordinate-based PDF adapter around the unchanged monetary text parser."""

import itertools
import re
from dataclasses import replace
from decimal import Decimal
from statistics import median

import numpy as np
from PIL import Image, ImageOps

from src.masking.money import detect_money

from .geometry import Word, bounds, row_boundary


def rows(words: list[Word]) -> list[list[Word]]:
    output: list[list[Word]] = []
    for word in sorted(words, key=lambda w: (w.center[1], w.x)):
        same = next(
            (
                r
                for r in reversed(output[-5:])
                if abs(median(w.center[1] for w in r) - word.center[1]) < max(4, median(w.height for w in r) * 0.55)
            ),
            None,
        )
        if same is None:
            output.append([word])
        else:
            same.append(word)
    return [sorted(r, key=lambda w: w.x) for r in output]


def grid(image: Image.Image) -> tuple[list[float], float]:
    """Infer only long ruled dividers; never infer columns from number order."""
    ratio = min(1, 850 / image.width)
    small = ImageOps.grayscale(image).resize((int(image.width * ratio), int(image.height * ratio)))
    pixels = np.asarray(small)
    columns = []
    for x in range(small.width):
        longest = run = total = 0
        for y in range(small.height):
            if pixels[y, x] < 130:
                run += 1
                total += 1
                longest = max(longest, run)
            else:
                run = 0
        if longest > max(25, small.height * 0.025) and total > small.height * 0.04:
            columns.append(x)
    groups: list[list[int]] = []
    for x in columns:
        if groups and x - groups[-1][-1] <= 3:
            groups[-1].append(x)
        else:
            groups.append([x])
    dividers = [sum(g) / len(g) / ratio for g in groups]
    return dividers, image.height


def _role(header: str) -> str:
    if re.search(r"(?i)цена", header):
        return "unit_price"
    if re.search(r"(?i)итого|всего|к оплате", header):
        return "total"
    if re.search(r"(?i)ндс", header):
        return "vat_amount"
    return "money"


def find_amounts(words: list[Word], image: Image.Image, *, cell_boxes: list[list[float]] | None = None) -> list[dict]:
    """Return independent page-local candidates, without accepting any mask."""
    found: list[dict] = []
    line_rows = rows(words)
    dividers, bottom = grid(image)
    predicted = bool(cell_boxes and len(dividers) < 2)
    if predicted:
        dividers = sorted(set([b[0] for b in cell_boxes] + [b[2] for b in cell_boxes]))
    gray = ImageOps.grayscale(image)
    pixels = np.asarray(gray)
    word_ids = {id(word): i for i, word in enumerate(words)}
    owned: list[tuple[int, int, int]] = []

    def active(x: float, row: list[Word]) -> bool:
        if predicted:
            return True
        center = int(median(w.center[1] for w in row))
        height = max(6, int(median(w.height for w in row)))
        samples = list(range(max(0, center - height), min(image.height, center + height + 1), max(1, height // 8)))
        hits = sum(
            any(pixels[y, xx] < 150 for xx in range(max(0, int(x) - 8), min(image.width, int(x) + 9))) for y in samples
        )
        return bool(samples) and hits / len(samples) > 0.75

    def index_row(row: list[Word]) -> bool:
        text = [w.text for w in row]
        return (
            len(text) >= 3
            and all(t.isdigit() for t in text)
            and [int(t) for t in text] == list(range(1, len(text) + 1))
        )

    def scan(selected: list[Word], header: str = "", role: str | None = None, *, multiline: bool = False) -> None:
        selected = [w for row in rows(selected) for w in row] if multiline else sorted(selected, key=lambda w: w.x)
        text = ""
        spans = []
        previous = None
        for word in selected:
            if text:
                text += (
                    "\n"
                    if previous and abs(previous.center[1] - word.center[1]) > max(previous.height, word.height) * 0.6
                    else " "
                )
            offset = len(text)
            text += word.text
            spans.append((offset, len(text), word))
            previous = word
        parser_text = re.sub(r"(?<!\w)[—–](?=\d)", "−", text)
        parser_text = re.sub(r"\)(?=\s*руб)", " ", parser_text, flags=re.IGNORECASE)
        parser_text = re.sub(r"(?<=%)\s*-\s*(?=\d)", lambda m: " " * len(m[0]), parser_text)
        offsets = list(range(len(parser_text)))
        # OCR often joins the leading thousands group (1438 820). Insert only
        # a grouping space, with an explicit mapping back to OCR word boxes.
        for match in reversed(list(re.finditer(r"(?<![\d.])(?P<lead>\d{4})(?= +\d{3}(?!\d))", parser_text))):
            at = match.start() + 1
            parser_text = parser_text[:at] + " " + parser_text[at:]
            offsets.insert(at, offsets[at])
        parsed = detect_money(parser_text, table_header=header)
        # A scanner may put the shared kopeks after a parenthetical wording.
        # The Word parser remains unchanged; only an explicit integral numeral
        # and adjacent matching wording with explicit kopeks form this PDF pair.
        combined = []
        skip = set()
        for i, item in enumerate(parsed):
            if i in skip:
                continue
            if i + 1 < len(parsed):
                other = parsed[i + 1]
                if (
                    item.kind == "numeric"
                    and other.kind == "words"
                    and item.canonical
                    and other.canonical
                    and "." not in item.canonical
                    and other.currency == "RUB"
                    and int(Decimal(item.canonical)) == int(Decimal(other.canonical))
                    and re.fullmatch(r"\s*\(\s*", parser_text[item.end : other.start])
                    and re.search(r"(?i)коп", parser_text[other.start : other.end])
                ):
                    item = replace(  # noqa: PLW2901 - adjacent candidates become one explicit paired region
                        item,
                        end=other.end,
                        canonical=other.canonical,
                        currency="RUB",
                        kind="paired",
                        warning="Проверьте составную запись суммы и копейки.",
                    )
                    skip.add(i + 1)
            combined.append(item)
        for item in combined:
            kopeks = re.match(r"(?i)\s*(\d{1,2})[|«» ]*\s*коп\w*\.?", parser_text[item.end :])
            if item.currency == "RUB" and item.canonical and "." not in item.canonical and kopeks:
                value = Decimal(item.canonical)
                fraction = Decimal(int(kopeks[1])).scaleb(-2)
                item = replace(  # noqa: PLW2901 - explicit OCR-separated kopeks
                    item,
                    end=item.end + kopeks.end(),
                    canonical=format(value - fraction if value < 0 else value + fraction, "f"),
                )
            item = replace(item, start=offsets[item.start], end=offsets[item.end - 1] + 1)  # noqa: PLW2901 - convert parser coordinates back to OCR tokens
            if not header and not (item.currency or item.role):
                continue
            if re.search(
                r"(?i)(?:раздел[уа]|пункт[уа]|позиц(?:ия|ии))\s*$", text[max(0, item.start - 20) : item.start]
            ):
                continue
            hit = [w for start, end, w in spans if start < item.end and item.start < end]
            if not hit:
                continue
            box = bounds(hit)
            segments = [
                (word_ids[id(w)], max(0, item.start - start), min(end, item.end) - start)
                for start, end, w in spans
                if start < item.end and item.start < end
            ]
            if any(a == b and x < last and first < y for a, x, y in segments for b, first, last in owned):
                continue
            owned.extend(segments)
            prefix = text[text.rfind("\n", 0, item.start) + 1 : item.start]
            local_role = _role(prefix) if re.search(r"(?i)цена|итого|всего|к оплате|ндс", prefix) else "money"
            if re.search(r"(?i)ндс\s*(?:\d{1,2}\s*%)?\s*[-–—:]?\s*$", text[max(0, item.start - 40) : item.start]):
                local_role = "vat_amount"
            found.append(
                {
                    "text": text[item.start : item.end],
                    "value": item.canonical,
                    "currency": item.currency or ("RUB" if re.search(r"(?i)руб|₽", header) else None),
                    "role": role or local_role,
                    "box": box,
                    "regions": [bounds(row) for row in rows(hit)],
                    "reason": "Денежная колонка" if header else "Валюта рядом с суммой",
                    "confidence": min(w.confidence for w in hit),
                    "decision": "pending",
                    "warnings": (
                        ["Валюта OCR не распознана; проверьте сумму."]
                        if not item.currency and not re.search(r"(?i)руб|₽|RUB|USD|EUR", header)
                        else []
                    )
                    + (
                        ["Знак OCR нормализован; проверьте его по скану."]
                        if parser_text[item.start : item.end] != text[item.start : item.end]
                        else []
                    )
                    + ([item.warning] if item.warning else [])
                    + (
                        ["Низкое качество OCR: проверьте цифры и область по скану."]
                        if min(w.confidence for w in hit) < 80
                        else []
                    ),
                }
            )

    # Multiline table prose may have skewed horizontal rules. Read only
    # contiguous rows bounded by the same two real vertical dividers.
    for left, right in itertools.pairwise(dividers):
        groups = []
        for row in line_rows:
            selected = [w for w in row if left < w.center[0] < right]
            if not selected or index_row(row) or not active(left, selected) or not active(right, selected):
                continue
            if (
                groups
                and min(w.y for w in selected) - max(w.y + w.height for w in groups[-1])
                < median(w.height for w in selected) * 2.5
                and not row_boundary(pixels, groups[-1], selected, left + 3, right - 3)
            ):
                groups[-1].extend(selected)
            else:
                groups.append(selected)
        for group in groups:
            if len(rows(group)) > 1:
                heading = []
                for word in group:
                    if re.search(r"\d", word.text):
                        break
                    heading.append(word.text)
                title = " ".join(heading)
                reliable = (
                    bool(re.match(r"(?i)^(?:цена|сумма|стоимость|ндс|итого)\b", title))
                    and len(title) < 180
                    and not re.search(r"(?i)договор|абзац|пункт|составляет|редакци", title)
                )
                scan(group, title if reliable else "", _role(title) if reliable else None, multiline=True)

    # Read full ruled cells first, so an amount in words spanning several lines
    # cannot create a later partial suffix candidate such as «пять рублей».
    ratio = min(1, 850 / image.width)
    small = gray.resize((int(image.width * ratio), int(image.height * ratio)))
    array = np.asarray(small) < 150
    horizontal = []
    for y in np.flatnonzero(array.sum(axis=1) > small.width * 0.15):
        longest = run = 0
        for pixel in array[y]:
            run = run + 1 if pixel else 0
            longest = max(longest, run)
        if longest > small.width * 0.15:
            horizontal.append(int(y))
    ygroups = []
    for y in horizontal:
        if ygroups and y - ygroups[-1][-1] <= 3:
            ygroups[-1].append(y)
        else:
            ygroups.append([y])
    lines = [sum(g) / len(g) / ratio for g in ygroups]
    for left, right in itertools.pairwise(dividers):

        def horizontal_active(y: float, left: float = left, right: float = right) -> bool:
            xs = list(range(max(0, int(left) + 3), min(image.width, int(right) - 3), max(1, int((right - left) / 20))))
            return (
                bool(xs)
                and sum(
                    any(pixels[yy, x] < 150 for yy in range(max(0, int(y) - 3), min(image.height, int(y) + 4)))
                    for x in xs
                )
                / len(xs)
                > 0.7
            )

        limits = [y for y in lines if horizontal_active(y)]
        for top, lower in itertools.pairwise(limits):
            selected = [w for w in words if left < w.center[0] < right and top < w.center[1] < lower]
            if len(rows(selected)) >= 2 and active(left, selected) and active(right, selected):
                scan(selected, multiline=True)

    # A summary label and the sole right-hand numeric cluster may be slightly
    # vertically displaced on a scanned table. Never join arbitrary columns.
    right_rows = rows([w for w in words if w.x > image.width * 0.7 and re.fullmatch(r"[+−\-\s\d.,()\[\]{}|]+", w.text)])
    for label in words:
        if not re.fullmatch(r"(?i)ндс|итого|всего", label.text):
            continue
        options = [
            r
            for r in right_rows
            if abs(median(w.center[1] for w in r) - label.center[1]) <= max(12, label.height * 1.5)
        ]
        if options:
            nearest = min(options, key=lambda r: abs(median(w.center[1] for w in r) - label.center[1]))
            scan([label, *nearest], role=_role(label.text))

    for row in line_rows:
        if index_row(row):
            continue
        boundaries = [0, *[x for x in dividers if active(x, row)], image.width]
        for left, right in itertools.pairwise(boundaries):
            scan([w for w in row if left <= w.center[0] < right])
    if len(dividers) < 2:
        return found
    height = median(w.height for w in words) if words else 10
    for left, right in itertools.pairwise(dividers):
        anchors = [
            w for w in words if left < w.center[0] < right and re.search(r"(?i)цена|сумма|стоимость|ндс|итого", w.text)
        ]
        for anchor in anchors:
            header_words = [
                w
                for w in words
                if left < w.center[0] < right
                and anchor.y - height * 2 <= w.y <= anchor.y + height * 4
                and not re.search(r"\d", w.text)
            ]
            heading = " ".join(w.text for r in rows(header_words) for w in r)
            if (
                not re.search(r"(?i)руб|₽|RUB|USD|EUR|цена|стоимость|сумма|итого", heading)
                or "%" in heading
                or re.search(r"(?i)договор", heading)
            ):
                continue
            y = max(w.y + w.height for w in header_words)
            for row in line_rows:
                if index_row(row) or not active(left, row) or not active(right, row):
                    continue
                selected = [w for w in row if left < w.center[0] < right and y < w.y < bottom]
                if selected and any(re.search(r"\d", w.text) for w in selected):
                    scan(selected, heading, _role(heading))
    return found
