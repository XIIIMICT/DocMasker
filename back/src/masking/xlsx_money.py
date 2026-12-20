"""Read-only money review for Excel; never produces masking decisions or keys."""

from __future__ import annotations

import hashlib
import posixpath
import re
from bisect import bisect_left, bisect_right
from dataclasses import dataclass, replace
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation, localcontext
from io import BytesIO
from typing import TYPE_CHECKING, TypedDict
from zipfile import ZipFile

from defusedxml.ElementTree import fromstring
from openpyxl.cell.cell import MergedCell
from openpyxl.styles.numbers import is_date_format
from openpyxl.utils.cell import coordinate_to_tuple, range_boundaries

from .money import detect_money
from .xlsm_input import MAX_PROPOSAL_TEXT, MAX_REVIEW_CELLS

if TYPE_CHECKING:
    from openpyxl.cell.cell import Cell
    from openpyxl.workbook.workbook import Workbook
    from openpyxl.worksheet.worksheet import Worksheet

_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_DOC_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_CURRENCY = re.compile(r"(?i)руб\w*\.?|₽|\bRUB\b|\bUSD\b|\bEUR\b|\bGBP\b|[$€£]")
_EXCLUDED = re.compile(r"(?i)дата|количество|кол-?во|артикул|идентификатор|номер|^№|ставка|%|сч[её]т\b")
_ROLES = (
    ("vat_amount", r"ндс"),
    ("total", r"итого|всего|к оплате"),
    ("unit_price", r"цена"),
    ("line_amount", r"сумма|стоимость"),
)
_SCALE_WARNING = "Масштаб не проверен. Проверьте масштаб; нормализованная сумма не определена."


class MoneyReview(TypedDict):
    source_sha256: str
    candidates: list[dict[str, object]]
    observations: list[dict[str, object]]
    coverage: list[dict[str, object]]


@dataclass(frozen=True)
class _Context:
    heading: str = ""
    role: str = "other"
    currency: str | None = None
    unit: str | None = None
    multiplier: int = 1
    excluded: bool = False


@dataclass(frozen=True)
class _RawCell:
    value: str | None
    kind: str
    formula: bool
    formula_kind: str
    num_fmt_id: int
    formula_ref: str | None = None


@dataclass(frozen=True)
class _Format:
    currency: str | None
    unit: str | None
    multiplier: int
    divisor: int
    locale: str | None
    decimals: int | None
    grouping: bool
    known: bool
    percent: bool


def _currency(text: str) -> str | None:
    match = _CURRENCY.search(text)
    if not match:
        return None
    value = match.group().upper()
    return "RUB" if value.startswith("РУБ") or value == "₽" else {"$": "USD", "€": "EUR", "£": "GBP"}.get(value, value)


def _unit(text: str) -> tuple[str | None, int]:
    if re.search(r"(?i)\bтыс\.?", text):
        return "тыс.", 1000
    if re.search(r"(?i)\bмлн\b|миллион", text):
        return "млн", 1000000
    return None, 1


def _heading(value: object) -> _Context | None:
    if not isinstance(value, str) or len(value) > 100:
        return None
    if re.search(r"\d", value) or detect_money(value):
        return None
    text = " ".join(value.casefold().split()).strip(" :")
    if _EXCLUDED.search(text):
        return _Context(heading=value, excluded=True)
    for role, pattern in _ROLES:
        if re.search(pattern, text):
            unit, multiplier = _unit(text)
            return _Context(value, role, _currency(text), unit, multiplier)
    # A second header line can be currency-only, but is never a role by itself.
    if _currency(text) and not re.search(r"\d", text):
        unit, multiplier = _unit(text)
        return _Context(value, "other", _currency(text), unit, multiplier)
    return None


def _format(code: str, number: Decimal | None) -> _Format:
    if len(code) > 255:
        raise ValueError("unsupported_workbook")
    # Format codes in the package use invariant separators. Locale identifiers
    # affect display, not Decimal parsing of the stored XML number.
    sections = re.split(r';(?=(?:[^"]*"[^"]*")*[^"]*$)', code)
    section = (
        sections[1]
        if number is not None and number < 0 and len(sections) > 1
        else sections[2]
        if number == 0 and len(sections) > 2
        else sections[0]
    )
    locale_match = re.search(r"\[\$[^\]]*-([0-9a-fA-F]+)\]", section)
    locale = locale_match.group(1).lstrip("0").lower() if locale_match else None
    known_locale = locale is None or locale in {"409", "419", "407"}
    currency = _currency(section)
    unit, multiplier = _unit(section)
    skeleton = re.sub(r'"[^"]*"|\\.|_.|\*.', "", section)
    skeleton = re.sub(
        r"\[(?:\$[^\]]*|black|blue|cyan|green|magenta|red|white|yellow|color\d+)\]", "", skeleton, flags=re.IGNORECASE
    )
    skeleton = re.sub(r"[$€£₽]", "", skeleton).strip(" +-()")
    percent = "%" in skeleton
    numeric = re.fullmatch(r"([#0,]+)(?:\.([#0]+))?(,*)", skeleton)
    trailing = len(skeleton) - len(skeleton.rstrip(",")) if numeric else 0
    # The integer group can consume scale commas; remove all trailing commas.
    core = skeleton.rstrip(",")
    numeric = re.fullmatch(r"(?:[#0]+|[#0]{1,3}(?:,[#0]{3})+)(?:\.([#0]+))?", core)
    known = known_locale and (numeric is not None or code == "General") and not percent
    decimals = len(numeric.group(1) or "") if numeric else None
    return _Format(
        currency, unit, multiplier, 1000**trailing, locale, decimals, "," in core.split(".")[0], known, percent
    )


def _number(value: str | None) -> Decimal | None:
    if value is None:
        return None
    try:
        number = Decimal(value)
    except InvalidOperation:
        return None
    if len(value) > 128 or not number.is_finite() or abs(number.adjusted()) > 324:
        raise ValueError("unsupported_workbook")
    return number


def _display(number: Decimal, fmt: _Format) -> str:
    if not fmt.known or fmt.decimals is None:
        return format(number, "f")
    with localcontext() as context:
        context.prec = max(40, len(number.as_tuple().digits) + 10)
        context.rounding = ROUND_HALF_UP
        scaled = number / fmt.divisor
        result = format(scaled, f",.{fmt.decimals}f" if fmt.grouping else f".{fmt.decimals}f")
    if fmt.locale == "409":
        return result
    if fmt.locale == "407":
        return result.replace(",", " ").replace(".", ",").replace(" ", ".")
    return result.replace(",", " ").replace(".", ",")


def _raw_cells(source: bytes, workbook: Workbook) -> dict[str, dict[str, _RawCell]]:
    """Supplement openpyxl with untouched numeric lexemes and formula caches."""
    result: dict[str, dict[str, _RawCell]] = {}
    with ZipFile(BytesIO(source)) as archive:
        root = fromstring(archive.read("xl/workbook.xml"))
        relations = fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        targets = {r.attrib["Id"]: r.attrib["Target"] for r in relations if r.attrib.get("TargetMode") != "External"}
        styles = (
            fromstring(archive.read("xl/styles.xml"))
            if "xl/styles.xml" in archive.namelist()
            else fromstring(b"<styleSheet/>")
        )
        xfs = styles.find(f"{{{_NS}}}cellXfs")
        format_ids = [int(x.attrib.get("numFmtId", "0")) for x in xfs] if xfs is not None else [0]
        for sheet in root.findall(f"{{{_NS}}}sheets/{{{_NS}}}sheet"):
            name = sheet.attrib["name"]
            if name not in workbook.sheetnames:
                continue
            target = targets[sheet.attrib[f"{{{_DOC_REL}}}id"]]
            path = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join("xl", target))
            xml = fromstring(archive.read(path))
            cells: dict[str, _RawCell] = {}
            formula_ranges: list[tuple[tuple[int, int, int, int], str, str]] = []
            for cell in xml.iter(f"{{{_NS}}}c"):
                formula = cell.find(f"{{{_NS}}}f")
                value = cell.find(f"{{{_NS}}}v")
                style = int(cell.attrib.get("s", "0"))
                cells[cell.attrib["r"]] = _RawCell(
                    value.text if value is not None else None,
                    cell.attrib.get("t", "n"),
                    formula is not None,
                    formula.attrib.get("t", "normal") if formula is not None else "",
                    format_ids[style],
                    formula.attrib.get("ref") if formula is not None else None,
                )
                if formula is not None and formula.attrib.get("t") in {"array", "dataTable"}:
                    ref = formula.attrib.get("ref")
                    if ref:
                        bounds = range_boundaries(ref)
                        min_col, min_row, max_col, max_row = bounds
                        if (
                            min_col is None
                            or min_row is None
                            or max_col is None
                            or max_row is None
                            or not 1 <= min_col <= max_col <= 16384
                            or not 1 <= min_row <= max_row <= 1048576
                        ):
                            raise ValueError("Invalid XLSX formula range")
                        formula_ranges.append(((min_col, min_row, max_col, max_row), formula.attrib["t"], ref))
            # Cover stored cells throughout the range, without materializing a
            # potentially worksheet-sized rectangle or evaluating any formula.
            positions = (
                sorted((*coordinate_to_tuple(coordinate), coordinate) for coordinate in cells) if formula_ranges else []
            )
            for (min_col, min_row, max_col, max_row), kind, ref in formula_ranges:
                start = bisect_left(positions, (min_row, 0, ""))
                end = bisect_right(positions, (max_row, 16385, ""))
                for _, column, coordinate in positions[start:end]:
                    original = cells[coordinate]
                    if min_col <= column <= max_col and not original.formula:
                        cells[coordinate] = replace(original, formula=True, formula_kind=kind, formula_ref=ref)
            result[name] = cells
    return result


def _hidden(worksheet: Worksheet, cell: Cell) -> bool:
    return (
        worksheet.sheet_state != "visible"
        or bool(worksheet.row_dimensions.get(cell.row) and worksheet.row_dimensions[cell.row].hidden)
        or any(d.hidden and d.min <= cell.column <= d.max for d in worksheet.column_dimensions.values())
    )


def _base(
    source_hash: str, index: int, worksheet: Worksheet, cell: Cell, raw: _RawCell, context: _Context
) -> dict[str, object]:
    return {
        "id": f"money:{source_hash}:{index}:{cell.coordinate}",
        "sheet": worksheet.title,
        "cell": cell.coordinate,
        "row": cell.row,
        "column": cell.column,
        "source_value": str(cell.value) if raw.formula else raw.value if raw.kind == "n" else str(cell.value),
        "source_type": "formula" if raw.formula else cell.data_type,
        "number_format": cell.number_format,
        "num_fmt_id": raw.num_fmt_id,
        "heading": context.heading,
        "role": context.role,
        "hidden": _hidden(worksheet, cell),
        "warnings": [],
    }


def _references(formula: str, workbook: Workbook) -> list[str]:
    warnings: list[str] = []
    if re.search(r"\[[^\]]+\][^!]*!", formula):
        warnings.append("Явная ссылка на внешнюю книгу; источник не открывается.")
    for sheet in workbook.worksheets:
        if sheet.sheet_state != "visible" and re.search(
            r"(?:'" + re.escape(sheet.title).replace("'", "''") + r"'|(?<!\w)" + re.escape(sheet.title) + r")!", formula
        ):
            warnings.append("Явная ссылка на скрытый лист.")
    return warnings


def review_money(source: bytes, workbook: Workbook) -> MoneyReview:
    """Inspect cells in the already-loaded workbook without changing any cell."""
    proposed_text = 0
    source_hash = hashlib.sha256(source).hexdigest()
    result: MoneyReview = {"source_sha256": source_hash, "candidates": [], "observations": [], "coverage": []}
    raw_sheets = _raw_cells(source, workbook)
    for index, worksheet in enumerate(workbook.worksheets):
        source_cells = raw_sheets[worksheet.title]
        contexts: dict[int, _Context] = {}
        ambiguous: dict[int, set[int]] = {}
        for merged in worksheet.merged_cells.ranges:
            if _heading(worksheet.cell(merged.min_row, merged.min_col).value):
                for row_index in range(merged.min_row, merged.max_row + 1):
                    ambiguous.setdefault(row_index, set()).update(range(merged.min_col, merged.max_col + 1))
                result["observations"].append(
                    {
                        "id": f"money:{source_hash}:{index}:merged:{merged}",
                        "sheet": worksheet.title,
                        "cell": str(merged),
                        "kind": "ambiguous_header",
                        "warnings": [
                            "Объединённый заголовок неоднозначен: роль и валюта не наследуются. Проверьте ячейки вручную."
                        ],
                    }
                )
        checked = 0
        for row in worksheet.iter_rows():
            populated = [
                c
                for c in row
                if not isinstance(c, MergedCell)
                and (c.value is not None or (c.coordinate in source_cells and source_cells[c.coordinate].formula))
            ]
            if not populated:
                contexts.clear()
                continue
            blocked = ambiguous.get(row[0].row, set())
            for column in blocked:
                contexts.pop(column, None)
            headings = {c.column: h for c in populated if (h := _heading(c.value)) is not None}
            # Summary labels are associated only with the single adjacent value.
            row_context: dict[int, _Context] = {}
            row_markers: set[int] = set()
            if len(populated) == 2:
                left, right = populated
                heading = headings.get(left.column)
                if heading and heading.role in {"total", "vat_amount"} and right.column == left.column + 1:
                    row_context[right.column] = heading
                    row_markers.add(left.column)
            for column, current_heading in headings.items():
                heading = current_heading
                if column not in blocked and column not in row_markers:
                    previous = contexts.get(column)
                    if heading.role == "other" and previous and not previous.excluded:
                        heading = _Context(
                            previous.heading + " · " + heading.heading,
                            previous.role,
                            heading.currency,
                            heading.unit,
                            heading.multiplier,
                        )
                    contexts[column] = heading
            for cell in row:
                if (
                    not isinstance(cell, MergedCell)
                    and cell.value is None
                    and not (cell.coordinate in source_cells and source_cells[cell.coordinate].formula)
                ):
                    contexts.pop(cell.column, None)
            for cell in populated:
                checked += 1
                if cell.column in headings:
                    continue
                raw = raw_sheets[worksheet.title].get(cell.coordinate)
                if raw is None:
                    continue
                context = row_context.get(cell.column, contexts.get(cell.column, _Context()))
                base = _base(source_hash, index, worksheet, cell, raw, context)
                numeric = _number(raw.value) if raw.kind == "n" else None
                fmt = _format(cell.number_format, numeric)
                own_currency = fmt.currency
                monetary = context.role != "other" or own_currency is not None
                if raw.formula and monetary:
                    cache_status = "missing" if raw.value is None else "error" if raw.kind == "e" else "saved"
                    result["observations"].append(
                        {
                            **base,
                            "kind": "formula",
                            "formula_kind": raw.formula_kind,
                            "formula_ref": raw.formula_ref,
                            "cached_value": raw.value,
                            "cache_status": cache_status,
                            "currency": own_currency or context.currency,
                            "warnings": _references(str(cell.value), workbook),
                        }
                    )
                    continue
                if cell.data_type == "e" and monetary:
                    result["observations"].append(
                        {
                            **base,
                            "kind": "error",
                            "cached_value": raw.value,
                            "warnings": ["Значение недоступно: " + str(raw.value)],
                        }
                    )
                    continue
                if cell.is_date or is_date_format(cell.number_format) or context.excluded or fmt.percent:
                    if own_currency and context.excluded:
                        result["observations"].append(
                            {
                                **base,
                                "kind": "conflict",
                                "warnings": [
                                    "Конфликт: заголовок «"
                                    + context.heading
                                    + "» противоречит денежному формату. Проверьте тип ячейки."
                                ],
                            }
                        )
                    continue
                if isinstance(cell.value, str):
                    previous = len(result["candidates"])
                    _text_items(result, base, cell.value, context)
                    proposed_text += len(cell.value) * (len(result["candidates"]) - previous)
                    if proposed_text > MAX_PROPOSAL_TEXT or len(result["candidates"]) > MAX_REVIEW_CELLS:
                        raise ValueError("unreviewable_content")
                elif numeric is not None and not monetary and not fmt.known:
                    result["observations"].append(
                        {
                            **base,
                            "kind": "unsupported_format",
                            "warnings": [_SCALE_WARNING, "Денежный контекст не установлен. Проверьте ячейку вручную."],
                        }
                    )
                elif numeric is not None and monetary:
                    warnings: list[str] = []
                    if own_currency and context.currency and own_currency != context.currency:
                        warnings.append("Валюта ячейки отличается от валюты заголовка.")
                    mixed_scale = (context.unit is not None and (fmt.divisor != 1 or fmt.unit is not None)) or (
                        fmt.unit is not None and fmt.divisor != 1
                    )
                    if not fmt.known or mixed_scale:
                        warnings.append(_SCALE_WARNING)
                    with localcontext() as decimal_context:
                        decimal_context.prec = max(40, len(numeric.as_tuple().digits) + 10)
                        normalized = (
                            None
                            if warnings and (mixed_scale or not fmt.known)
                            else format(numeric * context.multiplier * fmt.multiplier, "f")
                        )
                    result["candidates"].append(
                        {
                            **base,
                            "kind": "amount",
                            "text": raw.value,
                            "start": 0,
                            "end": len(raw.value or ""),
                            "display_value": _display(numeric, fmt),
                            "locale": fmt.locale,
                            "unit": context.unit or fmt.unit,
                            "display_divisor": str(fmt.divisor),
                            "normalized_amount": normalized,
                            "currency": own_currency or context.currency,
                            "reason": "денежный формат"
                            if own_currency
                            else "заголовок денежной колонки"
                            if context.heading
                            else "денежная подпись строки",
                            "decision": "pending",
                            "warnings": warnings,
                        }
                    )
        result["coverage"].append(
            {
                "sheet": worksheet.title,
                "state": worksheet.sheet_state,
                "checked_cells": checked,
                "hidden_rows": sum(bool(d.hidden) for d in worksheet.row_dimensions.values()),
                "hidden_columns": sum(bool(d.hidden) for d in worksheet.column_dimensions.values()),
                "status": "checked",
                "limitations": [
                    "Без пересчёта формул, внешних запросов и OCR. Косвенные зависимости не проверены.",
                    "Распознаются только однозначные заголовки; пустые участки прерывают наследование.",
                ],
            }
        )
    return result


def _text_items(result: MoneyReview, base: dict[str, object], text: str, context: _Context) -> None:
    for candidate in detect_money(text):
        start, end = candidate.start, candidate.end
        canonical = candidate.canonical
        if start > 0 and end < len(text) and text[start - 1] == "(" and text[end] == ")":
            start -= 1
            end += 1
            canonical = format(-Decimal(canonical), "f") if canonical is not None else None
        currency = candidate.currency or context.currency
        warnings = [candidate.warning] if candidate.warning else []
        if canonical is None:
            warnings.append(_SCALE_WARNING)
        if candidate.currency and context.currency and candidate.currency != context.currency:
            warnings.append("Валюта ячейки отличается от валюты заголовка.")
        # Text with its own monetary marker is independent of the display format.
        if context.unit:
            warnings.append(_SCALE_WARNING)
            canonical = None
        result["candidates"].append(
            {
                **base,
                "id": str(base["id"]) + f":{start}:{end}",
                "source_value": text,
                "kind": "amount",
                "text": text[start:end],
                "start": start,
                "end": end,
                "display_value": text[start:end],
                "locale": None,
                "unit": context.unit,
                "display_divisor": "1",
                "normalized_amount": canonical,
                "currency": currency,
                "role": context.role
                if context.role != "other"
                else candidate.role
                if candidate.role in {"unit_price", "vat_amount", "total"}
                else "other",
                "reason": candidate.reason,
                "decision": "pending",
                "warnings": warnings,
            }
        )
