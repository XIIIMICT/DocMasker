"""Review and mask XLSX workbook cells while preserving workbook structure."""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
from collections import defaultdict
from copy import copy
from dataclasses import dataclass
from decimal import Decimal
from io import BytesIO
from math import isfinite
from typing import TYPE_CHECKING, TypedDict, cast

from openpyxl import load_workbook
from openpyxl.styles import Side
from openpyxl.utils.cell import range_boundaries

from .config import get_config
from .core_metadata import mask_core_metadata, restore_core_metadata, unwrap_core_metadata
from .mapping import MaskKeys
from .review_cache import ReviewCache
from .review_types import analysis_context, scoped_masker, validate_analysis
from .rule_based import BANK_DETAILS, PERSON, PHONE, SNILS, Entity
from .schemas import MaskedEntity, XlsxAssignment, XlsxRangeAssignment
from .service import mask_text, unmask_text
from .variant_keys import bind_variant, unbind_variant
from .xlsx_manual_money import (
    ManualMoneySelection,
    ManualMoneySelectionError,
    manual_money_candidate,
    review_money_with_manual,
)
from .xlsx_money import review_money
from .xlsx_money_export import MoneyExportReview, merge_export_ranges, resolve_money_export
from .xlsx_money_package import MoneyPackage, restore_money_package

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from openpyxl.cell.cell import Cell
    from openpyxl.workbook.workbook import Workbook
    from openpyxl.worksheet.worksheet import Worksheet

    from .rule_based import RuleBasedMasker
    from .schemas import XlsxReviewAssignment, XlsxTextAssignment


_HEADER_SUFFIX = (
    r"(?: (?:сотрудника|работника|клиента|контрагента|организации|поставщика|получателя|плательщика|"
    r"физлица|юрлица|физического лица|юридического лица))?(?:\s*\([a-zа-яё .-]+\))?"
)
_COLUMN_HEADERS = {
    PERSON: re.compile(rf"(?:ф\.? ?и\.? ?о\.?|фамилия(?:, ?| / | )имя(?:, ?| / | )отчество){_HEADER_SUFFIX}"),
    BANK_DETAILS: re.compile(rf"(?:номер )?инн(?:\s*/\s*кпп)?{_HEADER_SUFFIX}"),
    SNILS: re.compile(rf"(?:номер )?снилс{_HEADER_SUFFIX}"),
    PHONE: re.compile(
        rf"(?:(?:номер|контактный|мобильный|рабочий|служебный|домашний|личный|сотовый|моб\.?) )*"
        rf"(?:тел(?:ефон(?:а|ы)?)?\.?|(?:mobile )?phone){_HEADER_SUFFIX}(?: [1-9][0-9]?)?"
    ),
}
_OTHER_ROW_HEADING = re.compile(
    r"(?:адрес|дата|место|номер|код|сумма|должность|отдел|подразделение|профессия|статус|"
    r"примечание|комментарий|организация|название|место работы|паспорт|почта|электронная почта|e-?mail|"
    r"фамилия|имя|отчество|контактное лицо|руководитель|менеджер|бухгалтер|инженер|директор|"
    r"нет|не указано|не указан|отсутствует)\b"
)
_NAME_WORD = re.compile(r"(?:[^\W\d_]+(?:[’'\u2011-][^\W\d_]+)*)|(?:[^\W\d_]\.){1,3}")
_PROSE_PERSON = re.compile(
    r"\b(?:[Сс]отрудник(?:а|у|ом|е|ица)?|[Рр]аботник(?:а|у|ом|е|ица)?|[Кк]лиент(?:а|у|ом|е|ка)?)[ \t]{1,8}"
    r"(?P<name>[А-ЯЁ][а-яё-]{1,39}[ \t]{1,8}[А-ЯЁ][а-яё-]{1,39}[ \t]{1,8}"
    r"[А-ЯЁ][а-яё-]{1,35}(?:вич|вна|ична))(?=[ \t]{0,8}(?:[,.;:]|$))"
)
_PLACEHOLDER = re.compile(r"\[[A-Z_]+_[1-9][0-9]*\]")
_MANUAL_HEADER = re.compile(
    rf"(?:адрес(?: регистрации| проживания| доставки| почтовый| юридический)?|юридический адрес|почтовый адрес|"
    rf"должность|отдел|подразделение|дата рождения|код|номер заказа|комментарий|примечание|"
    rf"email|e-mail|электронная почта|паспорт|сумма|фамилия|имя|отчество){_HEADER_SUFFIX}"
)
_ZERO_PADDED_FORMAT = re.compile(r"0{2,15}")
_XL_INTEGER = re.compile(r"-?[0-9]{1,15}")
_XL_NUMBER = re.compile(r"-?[0-9]{1,16}(?:\.[0-9]{1,17})?(?:[eE][+-]?[0-9]{1,3})?")
_NUMERIC_KEY_PREFIX = "# xlsx-number "
_NUMERIC_KEY = re.compile(
    rf"^{_NUMERIC_KEY_PREFIX}([0-9]{{1,7}}) ([A-Z]{{1,3}}[1-9][0-9]{{0,6}}) (\S+)\r?$",
    re.MULTILINE,
)
_REVIEW_BORDER_COLORS = {
    "accepted": "16A34A",
    "pending": "D97706",
    "rejected": "DC2626",
}
_REVIEW_CACHE = ReviewCache()
_REVIEW_CACHE_KEY = secrets.token_bytes(32)


class XlsxProposal(TypedDict):
    """One detector match tied to a stable sheet, cell and text range."""

    id: str
    sheet: str
    cell: str
    row: int
    column: int
    value: str
    text: str
    label: str
    detail_kind: str | None
    dictionary_match: bool
    start: int
    end: int
    decision: str
    assigned: bool


@dataclass
class _MaskPlan:
    cells: dict[tuple[str, str], str]
    markers: dict[str, str]
    keys: _XlsxMaskKeys


@dataclass
class _ManualTargets:
    axes: dict[tuple[str, int], tuple[int, str]]
    cells: dict[tuple[int, int], tuple[int, str]]
    texts: dict[tuple[int, int], list[tuple[int, XlsxTextAssignment]]]


class _XlsxMaskKeys(MaskKeys):
    """Keep the legacy YAML sections and annotate numeric cells in comments."""

    def __init__(self) -> None:
        super().__init__()
        self._numeric_cells: list[str] = []
        self.recovery_comment: str | None = None

    def remember_number(self, sheet_index: int, coordinate: str, masked: str) -> None:
        self._numeric_cells.append(f"{_NUMERIC_KEY_PREFIX}{sheet_index} {coordinate} {masked}")

    def to_yaml(self) -> str:
        document = super().to_yaml()
        comments = [*self._numeric_cells, *([self.recovery_comment] if self.recovery_comment else [])]
        if not comments:
            return document
        return "\n".join([document.rstrip("\n"), *comments, ""])


def _text_cell(cell: Cell) -> str | None:
    """Return plain text from a cell, excluding formulas and error values."""
    return cell.value if cell.data_type not in {"f", "e"} and isinstance(cell.value, str) else None


def _normalize_heading(text: str) -> str:
    return " ".join(text.casefold().replace("_", " ").strip(" .:\t\r\n").split())


def _column_header(text: str) -> str | None:
    if len(text) > 80:
        return None
    normalized = _normalize_heading(text)
    return next((label for label, pattern in _COLUMN_HEADERS.items() if pattern.fullmatch(normalized)), None)


def _name_word_count(text: str | None) -> int:
    """Separate a horizontal name field from a row of column headings."""
    if not text or len(text) > 160 or _OTHER_ROW_HEADING.match(_normalize_heading(text)):
        return 0
    words = text.split()
    return len(words) if all(_NAME_WORD.fullmatch(word) for word in words) else 0


def _row_name_fields(
    populated: list[tuple[int, Cell]], headers: dict[int, str], columns: dict[int, str], following_row: tuple[Cell, ...]
) -> tuple[set[int], set[int]]:
    """Recognize value cells to the right of a ФИО label in a form or a transposed table."""
    markers: set[int] = set()
    values: set[int] = set()
    for index, (marker_column, marker) in enumerate(populated):
        if headers.get(marker_column) != PERSON:
            continue
        explicit = str(marker.value).rstrip().endswith(":")
        below = _text_cell(following_row[marker_column - 1]) if following_row else None
        if not explicit and below and _column_header(below) is None and _name_word_count(below):
            continue
        neighboring: list[tuple[int, int]] = []
        for offset in range(index + 1, len(populated)):
            column, cell = populated[offset]
            if column in headers or columns.get(column) not in (None, PERSON):
                break
            words = _name_word_count(_text_cell(cell))
            if not words or (neighboring and (neighboring[0][1] == 1) != (words == 1)):
                break
            neighboring.append((column, words))
        if neighboring and (explicit or neighboring[0][1] >= 2 or len(neighboring) == 3):
            markers.add(marker_column)
            values.update(column for column, _words in neighboring)
    return markers, values


def _integer_cell_text(cell: Cell) -> str | None:
    """Use the exact digits of a nonnegative whole number, including simple zero padding."""
    value = cell.value
    if cell.data_type != "n" or not isinstance(value, (int, float)) or not 0 <= value < 10**15:
        return None
    integer = int(value)
    if integer != value:
        return None
    digits = str(integer)
    if _ZERO_PADDED_FORMAT.fullmatch(cell.number_format):
        return digits.zfill(len(cell.number_format))
    return digits


def _cell_matches(cell: Cell, label: str | None, masker: RuleBasedMasker) -> tuple[str, list[Entity]]:
    text = _text_cell(cell)
    if text is not None:
        heading, separator, value = text.partition(":")
        if separator and _column_header(heading) == PERSON and not _PLACEHOLDER.fullmatch(value.strip()):
            matches = masker.detect_field(text, PERSON, value_start=len(heading) + 1)
            if matches is not None:
                return text, matches
        if label == PERSON and _PLACEHOLDER.fullmatch(text.strip()):
            label = None
    if label is not None:
        candidate = text
        if candidate is None and label != PERSON:
            candidate = _integer_cell_text(cell)
        if candidate is not None and (matches := masker.detect_field(candidate, label)) is not None:
            return candidate, matches
    if text is not None:
        matches = masker.detect(text, prefilter=True)
        if PERSON in masker.labels:
            for match in _PROSE_PERSON.finditer(text):
                start, end = match.span("name")
                overlapping = [item for item in matches if item.start < end and item.end > start]
                if any(item.label != PERSON or item.start < start or item.end > end for item in overlapping):
                    continue
                contextual = masker.detect_field(match["name"], PERSON) or []
                full_name = next(
                    (
                        item
                        for item in contextual
                        if item.label == PERSON and item.start == 0 and item.end == end - start
                    ),
                    None,
                )
                if full_name is not None:
                    matches = [item for item in matches if item not in overlapping]
                    matches.append(
                        Entity(PERSON, full_name.text, start, end, dictionary_match=full_name.dictionary_match)
                    )
        return text, matches
    return "", []


def _assignments_by_sheet(workbook: Workbook, assignments: Sequence[XlsxReviewAssignment]) -> dict[str, _ManualTargets]:
    targets: dict[str, _ManualTargets] = {}
    if not assignments:
        return targets
    sizes = {sheet.title: {"row": sheet.max_row, "column": sheet.max_column} for sheet in workbook.worksheets}
    labels = set(get_config().label_ids()) - {"amount"}
    for order, assignment in enumerate(assignments):
        size = sizes.get(assignment.sheet)
        if size is None or assignment.label not in labels:
            raise ValueError("Invalid XLSX assignment target")
        target = targets.setdefault(assignment.sheet, _ManualTargets({}, {}, {}))
        if isinstance(assignment, XlsxAssignment):
            if assignment.index > size[assignment.axis]:
                raise ValueError("Invalid XLSX assignment target")
            target.axes[(assignment.axis, assignment.index)] = (order, assignment.label)
        elif isinstance(assignment, XlsxRangeAssignment):
            if not (
                1 <= assignment.top <= assignment.bottom <= size["row"]
                and 1 <= assignment.left <= assignment.right <= size["column"]
                and (assignment.bottom - assignment.top + 1) * (assignment.right - assignment.left + 1) <= 10_000
            ):
                raise ValueError("Invalid XLSX range assignment")
            for row in range(assignment.top, assignment.bottom + 1):
                for column in range(assignment.left, assignment.right + 1):
                    target.cells[(row, column)] = (order, assignment.label)
        else:
            if assignment.row > size["row"] or assignment.column > size["column"]:
                raise ValueError("Invalid XLSX selection target")
            value = _manual_value(
                workbook[assignment.sheet].cell(assignment.row, assignment.column), allow_heading=True
            )
            if (
                value != assignment.value
                or not 0 <= assignment.start < assignment.end <= len(value)
                or not value[assignment.start : assignment.end].strip()
            ):
                raise ValueError("Stale or invalid XLSX text selection")
            target.texts.setdefault((assignment.row, assignment.column), []).append((order, assignment))
    return targets


def _table_headers(worksheet: Worksheet) -> set[tuple[int, int]]:
    headings = set()
    for table in worksheet.tables.values():
        if table.headerRowCount == 0:
            continue
        first_column, row, last_column, _end = range_boundaries(table.ref)
        headings.update((row, column) for column in range(first_column, last_column + 1))
    return headings


def _manual_value(cell: Cell, *, allow_heading: bool = False) -> str:
    """Return an editable nonempty data value, keeping the original text intact."""
    text = _text_cell(cell)
    if text is not None:
        if _PLACEHOLDER.fullmatch(text.strip()) or (
            not allow_heading and len(text) <= 80 and _MANUAL_HEADER.fullmatch(_normalize_heading(text))
        ):
            return ""
        return text if text.strip() else ""
    value = cell.value
    if cell.data_type != "n" or not isinstance(value, (int, float)) or not -(10**15) < value < 10**15:
        return ""
    return _integer_cell_text(cell) or str(value)


def search_xlsx_review_in_memory(source: bytes, *, text: str) -> list[dict[str, object]]:
    """Find every case-insensitive query occurrence in editable workbook cells."""
    query = text.strip().casefold()
    if not query:
        raise ValueError("Empty workbook search")
    workbook = load_workbook(BytesIO(source), data_only=False, read_only=False)
    hits: list[dict[str, object]] = []
    try:
        for worksheet in workbook.worksheets:
            for row in worksheet.iter_rows():
                for cell in row:
                    value = _manual_value(cell, allow_heading=True)
                    if not value:
                        continue
                    folded_parts: list[str] = []
                    origins: list[int] = []
                    for index, character in enumerate(value):
                        folded = character.casefold()
                        folded_parts.append(folded)
                        origins.extend([index] * len(folded))
                    folded_value = "".join(folded_parts)
                    offset = 0
                    while (found := folded_value.find(query, offset)) >= 0:
                        end_folded = found + len(query)
                        if found < len(origins) and end_folded <= len(origins):
                            start = origins[found]
                            end = origins[end_folded - 1] + 1
                            hits.append(
                                {
                                    "sheet": worksheet.title,
                                    "cell": cell.coordinate,
                                    "row": cell.row,
                                    "column": cell.column,
                                    "value": value,
                                    "start": start,
                                    "end": end,
                                }
                            )
                            if len(hits) > 10_000:
                                raise ValueError("Too many workbook search matches")
                        offset = found + max(1, len(query))
    finally:
        workbook.close()
    return hits


def _proposals(
    workbook: Workbook,
    masker: RuleBasedMasker,
    assignments: Sequence[XlsxReviewAssignment] = (),
    *,
    baseline: list[XlsxProposal] | None = None,
    progress: Callable[[int], None] | None = None,
) -> list[XlsxProposal]:
    proposals: list[XlsxProposal] = []
    base_cells: dict[tuple[str, str], list[XlsxProposal]] = defaultdict(list)
    for item in baseline or []:
        base_cells[(item["sheet"], item["cell"])].append(item)
    targets = _assignments_by_sheet(workbook, assignments)
    total_rows = max(1, sum(worksheet.max_row for worksheet in workbook.worksheets))
    completed_rows = 0
    progress_interval = max(1, total_rows // 50)
    for worksheet in workbook.worksheets:
        column_labels: dict[int, str] = {}
        target = targets.get(worksheet.title, _ManualTargets({}, {}, {}))
        axes = target.axes
        table_headers = _table_headers(worksheet) if axes or target.cells else set()
        rows = iter(worksheet.iter_rows())
        row = next(rows, ())
        row_number = 0
        while row:
            row_number += 1
            following_row = next(rows, ())
            populated = [(column, cell) for column, cell in enumerate(row, 1) if cell.value not in (None, "")]
            row = following_row
            if not populated:
                column_labels.clear()
                completed_rows += 1
                if progress and (completed_rows % progress_interval == 0 or completed_rows == total_rows):
                    progress(min(90, completed_rows * 90 // total_rows))
                continue
            headers = {
                column: label
                for column, cell in populated
                if (text := _text_cell(cell)) is not None and (label := _column_header(text)) is not None
            }
            row_markers, row_names = _row_name_fields(populated, headers, column_labels, following_row)
            column_labels.update((column, label) for column, label in headers.items() if column not in row_markers)
            row_assignment = axes.get(("row", row_number), (-1, ""))
            for column, cell in populated:
                label = None
                if column not in headers:
                    label = PERSON if column in row_names else column_labels.get(column)
                manual_order, manual_label = max(
                    row_assignment,
                    axes.get(("column", column), (-1, "")),
                    target.cells.get((row_number, column), (-1, "")),
                )
                manual = (
                    _manual_value(cell)
                    if manual_label and column not in headers and (row_number, column) not in table_headers
                    else ""
                )
                if manual:
                    value = manual
                    start = len(manual) - len(manual.lstrip())
                    matches = [Entity(manual_label, manual.strip(), start, len(manual.rstrip()))]
                elif baseline is None:
                    value, matches = _cell_matches(cell, label, masker)
                else:
                    originals = base_cells.get((worksheet.title, cell.coordinate), [])
                    value = originals[0]["value"] if originals else ""
                    matches = [
                        Entity(
                            item["label"],
                            item["text"],
                            item["start"],
                            item["end"],
                            detail_kind=item["detail_kind"],
                            dictionary_match=bool(item.get("dictionary_match", False)),
                        )
                        for item in originals
                    ]
                # Money has its own read-only review and can never enter export.
                matches = [entity for entity in matches if entity.label != "amount"]
                original_indices = {id(entity): index for index, entity in enumerate(matches)}
                selected_entities: list[Entity] = []
                for order, selected in target.texts.get((row_number, column), []):
                    if order < manual_order:
                        continue
                    value = selected.value
                    entity = Entity(selected.label, value[selected.start : selected.end], selected.start, selected.end)
                    matches = [
                        item
                        for item in matches
                        if item.end <= entity.start
                        or item.start >= entity.end
                        or (getattr(masker, "review_selection_version", 0) and item.label != entity.label)
                    ]
                    selected_entities = [
                        item for item in selected_entities if item.end <= entity.start or item.start >= entity.end
                    ]
                    matches.append(entity)
                    selected_entities.append(entity)
                matches.sort(key=lambda item: item.start)
                for index, entity in enumerate(matches):
                    if entity in selected_entities:
                        suffix = f"selected:{entity.start}:{entity.end}:{entity.label}"
                    else:
                        original_index = original_indices.get(id(entity), index)
                        suffix = (
                            f"assigned:{manual_label}" if manual else f"{entity.start}:{entity.end}:{original_index}"
                        )
                    proposals.append(
                        {
                            "id": f"{worksheet.title}!{cell.coordinate}:{suffix}",
                            "sheet": worksheet.title,
                            "cell": cell.coordinate,
                            "row": row_number,
                            "column": column,
                            "value": value,
                            "text": entity.text,
                            "label": entity.label,
                            "detail_kind": entity.detail_kind,
                            "dictionary_match": entity.dictionary_match,
                            "start": entity.start,
                            "end": entity.end,
                            "decision": "pending",
                            "assigned": bool(manual) or entity in selected_entities,
                        }
                    )
            completed_rows += 1
            if progress and (completed_rows % progress_interval == 0 or completed_rows == total_rows):
                progress(min(90, completed_rows * 90 // total_rows))
    if progress:
        progress(90)
    return proposals


def _preview_cells(worksheet: Worksheet, proposals: list[XlsxProposal]) -> list[dict[str, object]]:
    """Show the real top-left cells and context around every detected cell."""
    row_count, column_count = worksheet.max_row, worksheet.max_column
    positions = {
        (row, column) for row in range(1, min(row_count, 12) + 1) for column in range(1, min(column_count, 8) + 1)
    }
    matched_values = {proposal["cell"]: proposal["value"] for proposal in proposals}
    for proposal in proposals:
        hit_row, hit_column = proposal["row"], proposal["column"]
        for row in range(max(1, hit_row - 1), min(row_count, hit_row + 1) + 1):
            for column in range(max(1, hit_column - 1), min(column_count, hit_column + 1) + 1):
                positions.add((row, column))
        positions.add((1, hit_column))
    cells: list[dict[str, object]] = []
    for row, column in sorted(positions):
        cell = worksheet.cell(row=row, column=column)
        if cell.value is not None:
            cells.append(
                {
                    "coordinate": cell.coordinate,
                    "row": row,
                    "column": column,
                    "value": matched_values.get(cell.coordinate, str(cell.value)),
                }
            )
    return cells


def inspect_xlsx_in_memory(source: bytes, *, sheet: str = "", row: int = 0, column: int = 0) -> dict[str, object]:
    """Return a bounded workbook preview without running sensitive-data detection."""
    workbook = load_workbook(BytesIO(source), data_only=False, read_only=False)
    if sheet or row or column:
        if (
            sheet not in workbook.sheetnames
            or not 1 <= row <= workbook[sheet].max_row
            or not 1 <= column <= workbook[sheet].max_column
        ):
            raise ValueError("Invalid XLSX cell selection")
        cell = workbook[sheet].cell(row, column)
        value = _manual_value(cell, allow_heading=True)
        return {
            "selected_cell": {"sheet": sheet, "row": row, "column": column, "value": value, "editable": bool(value)}
        }
    return {
        "sheets": [
            {
                "name": worksheet.title,
                "row_count": worksheet.max_row,
                "column_count": worksheet.max_column,
                "cells": _preview_cells(worksheet, []),
            }
            for worksheet in workbook.worksheets
        ]
    }


def review_xlsx_in_memory(
    source: bytes,
    masker: RuleBasedMasker,
    assignments: Sequence[XlsxReviewAssignment] = (),
    *,
    progress: Callable[[int], None] | None = None,
    include_amounts: bool = True,
    selected_types: tuple[str, ...] | None = None,
) -> dict[str, object]:
    """Return actual worksheet cells plus deterministic proposals, without edits."""
    workbook = load_workbook(BytesIO(source), data_only=False, read_only=False)
    masker = scoped_masker(masker, selected_types)
    _validate_selected_assignments(assignments, selected_types)
    proposals = _review_proposals(source, workbook, masker, assignments, progress=progress)
    if progress:
        progress(95)
    by_sheet: dict[str, list[XlsxProposal]] = defaultdict(list)
    for proposal in proposals:
        by_sheet[proposal["sheet"]].append(proposal)
    sheets = [
        {
            "name": worksheet.title,
            "row_count": worksheet.max_row,
            "column_count": worksheet.max_column,
            "cells": _preview_cells(worksheet, by_sheet[worksheet.title]),
        }
        for worksheet in workbook.worksheets
    ]
    money_review = (
        review_money(source, workbook)
        if ("amount" in selected_types if selected_types is not None else include_amounts)
        else None
    )
    if progress:
        progress(100)
    result = {"proposals": proposals, "sheets": sheets, "money_review": money_review}
    if selected_types is not None:
        result["analysis"] = analysis_context(
            source, "xlsx", selected_types, [item.model_dump() for item in assignments]
        )
    return result


def _review_proposals(
    source: bytes,
    workbook: Workbook,
    masker: RuleBasedMasker,
    assignments: Sequence[XlsxReviewAssignment],
    *,
    progress: Callable[[int], None] | None = None,
) -> list[XlsxProposal]:
    """Reuse only detections bound to exact source bytes, rules and assignments."""
    fingerprint = hmac.new(_REVIEW_CACHE_KEY, source, hashlib.sha256)
    fingerprint.update(repr((masker.config, masker.labels, getattr(masker, "review_selection_version", 0))).encode())
    base_fingerprint = fingerprint.copy()
    base_fingerprint.update(b"[]")
    fingerprint.update(json.dumps([item.model_dump() for item in assignments], sort_keys=True).encode())
    key = fingerprint.digest()
    cached = _REVIEW_CACHE.get(key)
    if cached is not None:
        if progress:
            progress(90)
        return cast("list[XlsxProposal]", json.loads(cached))
    base = _REVIEW_CACHE.get(base_fingerprint.digest()) if assignments else None
    baseline = cast("list[XlsxProposal]", json.loads(base)) if base is not None else None
    proposals = _proposals(workbook, masker, assignments, baseline=baseline, progress=progress)
    _REVIEW_CACHE.put(key, json.dumps(proposals, ensure_ascii=False).encode())
    return proposals


def _edited_proposal(proposal: XlsxProposal, raw_range: object) -> XlsxProposal:
    if not isinstance(raw_range, dict):
        raise TypeError("Invalid XLSX review range")
    start, end = raw_range.get("start"), raw_range.get("end")
    value = proposal["value"]
    if type(start) is not int or type(end) is not int or not 0 <= start < end <= len(value):
        raise ValueError("Invalid XLSX review range")
    text = value[start:end]
    if not text.strip():
        raise ValueError("Empty XLSX review range")
    return {**proposal, "start": start, "end": end, "text": text}


def _resolve_review(
    workbook: Workbook,
    decisions: list[dict[str, object]],
    masker: RuleBasedMasker,
    assignments: Sequence[XlsxReviewAssignment],
    *,
    preview: bool = False,
    include_rejected: bool = False,
    known_proposals: list[XlsxProposal] | None = None,
) -> list[XlsxProposal]:
    proposals = _proposals(workbook, masker, assignments) if known_proposals is None else known_proposals
    known = {item["id"]: item for item in proposals}
    resolved: dict[str, XlsxProposal] = {}
    choices = {"accepted", "rejected", "pending"} if preview else {"accepted", "rejected"}
    for item in decisions:
        if item.get("label") == "amount" or item.get("kind") in {"amount", "money_review"}:
            raise ValueError("Money review decisions cannot be exported")
        proposal_id = item.get("id") if isinstance(item, dict) else None
        decision = item.get("decision") if isinstance(item, dict) else None
        if (
            not isinstance(proposal_id, str)
            or proposal_id not in known
            or proposal_id in resolved
            or not isinstance(decision, str)
            or decision not in choices
        ):
            raise ValueError("Invalid XLSX review decisions")
        original = known[proposal_id]
        proposal = _edited_proposal(original, item["range"]) if "range" in item else original
        resolved[proposal_id] = {**proposal, "decision": decision}
    if len(resolved) != len(known):
        raise ValueError("Unresolved XLSX review proposals")

    previous_end: dict[tuple[str, str], int] = {}
    for item in sorted(resolved.values(), key=lambda entry: entry["start"]):
        if getattr(masker, "review_selection_version", 0) and (include_rejected or item["decision"] == "rejected"):
            continue
        cell = (item["sheet"], item["cell"])
        if item["start"] < previous_end.get(cell, 0):
            raise ValueError("Overlapping XLSX review ranges")
        previous_end[cell] = item["end"]
    return [
        resolved[item["id"]] for item in proposals if include_rejected or resolved[item["id"]]["decision"] != "rejected"
    ]


def apply_xlsx_review_in_memory(
    source: bytes,
    decisions: list[dict[str, object]],
    masker: RuleBasedMasker,
    assignments: Sequence[XlsxReviewAssignment] = (),
    *,
    money_review: MoneyExportReview | None = None,
    selected_types: tuple[str, ...] | None = None,
    analysis_id: str | None = None,
) -> tuple[bytes, MaskKeys, list[dict[str, str]]]:
    """Apply validated and completely resolved decisions to the original workbook."""
    validate_analysis(source, "xlsx", selected_types, analysis_id, [item.model_dump() for item in assignments])
    _validate_selected_assignments(assignments, selected_types)
    if selected_types is not None and "amount" not in selected_types and money_review is not None:
        raise ValueError("Суммы не входят в выбранный набор типов.")
    masker = scoped_masker(masker, selected_types)
    workbook = load_workbook(BytesIO(source), data_only=False, read_only=False)
    accepted = merge_export_ranges(
        _resolve_review(workbook, decisions, masker, assignments),
        resolve_money_export(source, workbook, money_review, preview=False),
    )
    if any(item["label"] == "amount" for item in accepted):
        masked, plan, _report = _money_package_result(source, workbook, accepted)
        masked, keys = mask_core_metadata(source, masked, plan.keys, "xlsx")
        if selected_types is not None:
            masked, keys = bind_variant(masked, keys, analysis_id or "", selected_types)
        return masked, keys, [{"label": item["label"], "text": item["text"]} for item in accepted]
    masked, keys, entities = _export_masked_workbook(workbook, accepted)
    masked, keys = mask_core_metadata(source, masked, keys, "xlsx")
    if selected_types is not None:
        masked, keys = bind_variant(masked, keys, analysis_id or "", selected_types)
    return masked, keys, entities


def preview_xlsx_in_memory(
    source: bytes,
    decisions: list[dict[str, object]],
    masker: RuleBasedMasker,
    assignments: Sequence[XlsxReviewAssignment] = (),
    *,
    money_review: MoneyExportReview | None = None,
    selected_types: tuple[str, ...] | None = None,
    analysis_id: str | None = None,
) -> dict[str, object]:
    """Return the exact export placeholders and keys, provisionally applying pending decisions."""
    validate_analysis(source, "xlsx", selected_types, analysis_id, [item.model_dump() for item in assignments])
    _validate_selected_assignments(assignments, selected_types)
    if selected_types is not None and "amount" not in selected_types and money_review is not None:
        raise ValueError("Суммы не входят в выбранный набор типов.")
    masker = scoped_masker(masker, selected_types)
    workbook = load_workbook(BytesIO(source), data_only=False, read_only=False)
    masked = _resolve_review(
        workbook,
        decisions,
        masker,
        assignments,
        preview=True,
        known_proposals=_review_proposals(source, workbook, masker, assignments),
    )
    masked = merge_export_ranges(masked, resolve_money_export(source, workbook, money_review, preview=True))
    plan = _mask_plan(workbook, masked, allow_amounts=money_review is not None)
    if any(item["label"] == "amount" for item in masked):
        _result, plan, report = _money_package_result(source, workbook, masked)
        return {"markers": plan.markers, "keys": plan.keys.to_yaml(), "money_safety": report}
    return {"markers": plan.markers, "keys": plan.keys.to_yaml()}


def review_xlsx_preview_in_memory(
    source: bytes,
    decisions: list[dict[str, object]],
    masker: RuleBasedMasker,
    assignments: Sequence[XlsxReviewAssignment] = (),
    *,
    masked: bool = False,
    decorate: bool = True,
    money_review: MoneyExportReview | None = None,
    selected_types: tuple[str, ...] | None = None,
    analysis_id: str | None = None,
) -> bytes:
    """Return a display-only workbook with review state marked on affected cells."""
    validate_analysis(source, "xlsx", selected_types, analysis_id, [item.model_dump() for item in assignments])
    _validate_selected_assignments(assignments, selected_types)
    if selected_types is not None and "amount" not in selected_types and money_review is not None:
        raise ValueError("Суммы не входят в выбранный набор типов.")
    masker = scoped_masker(masker, selected_types)
    workbook = load_workbook(BytesIO(source), data_only=False, read_only=False)
    resolved = _resolve_review(
        workbook,
        decisions,
        masker,
        assignments,
        preview=True,
        include_rejected=not masked,
        known_proposals=_review_proposals(source, workbook, masker, assignments),
    )

    money = resolve_money_export(source, workbook, money_review, preview=True)
    resolved = merge_export_ranges(resolved, money) if masked else resolved + money
    if masked and money:
        result, _plan, _report = _money_package_result(source, workbook, resolved)
        return result
    if masked:
        plan = _mask_plan(workbook, resolved, allow_amounts=money_review is not None)
        for (sheet_name, coordinate), value in plan.cells.items():
            cell = workbook[sheet_name][coordinate]
            cell.value = value
            cell.data_type = "s"
    for proposal in resolved if decorate else []:
        cell = workbook[proposal["sheet"]][proposal["cell"]]
        color = _REVIEW_BORDER_COLORS.get(proposal["decision"], "D97706")
        border = copy(cell.border)
        side = Side(style="medium", color=color)
        border.left = side
        border.right = side
        border.top = side
        border.bottom = side
        cell.border = border

    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def _mask_plan(workbook: Workbook, accepted: list[XlsxProposal], *, allow_amounts: bool = False) -> _MaskPlan:
    if not allow_amounts and any(item["label"] == "amount" for item in accepted):
        raise ValueError("Money review decisions cannot be exported")
    by_cell: dict[tuple[str, str], list[XlsxProposal]] = defaultdict(list)
    for item in accepted:
        by_cell[(item["sheet"], item["cell"])].append(item)

    worksheets = {worksheet.title: (index, worksheet) for index, worksheet in enumerate(workbook.worksheets)}
    keys = _XlsxMaskKeys()
    cells: dict[tuple[str, str], str] = {}
    markers: dict[str, str] = {}
    for (sheet_name, coordinate), items in by_cell.items():
        sheet_index, worksheet = worksheets[sheet_name]
        cell = worksheet[coordinate]
        spans = [
            MaskedEntity(label=item["label"], text=item["text"], start=item["start"], end=item["end"], score=1.0)
            for item in items
        ]
        masked = mask_text(items[0]["value"], spans, keys)
        cells[(sheet_name, coordinate)] = masked
        markers.update((item["id"], keys.placeholder(item["label"], item["text"])) for item in items)
        if cell.data_type == "n":
            keys.remember_number(sheet_index, coordinate, masked)
    return _MaskPlan(cells, markers, keys)


def _money_package_result(
    source: bytes, workbook: Workbook, accepted: list[XlsxProposal]
) -> tuple[bytes, _MaskPlan, dict[str, object]]:
    package, plan, report = _prepare_money_package(source, workbook, accepted)
    result, recovery = package.export()
    plan.keys.recovery_comment = recovery
    return result, plan, report


def _prepare_money_package(
    source: bytes, workbook: Workbook, accepted: list[XlsxProposal]
) -> tuple[MoneyPackage, _MaskPlan, dict[str, object]]:
    plan = _mask_plan(workbook, accepted, allow_amounts=True)
    original = review_money(source, workbook)
    selected_ids = {item["id"] for item in accepted if item["label"] == "amount"}
    selected = [item for item in original["candidates"] if item["id"] in selected_ids]
    # Accepted manual spans have already been validated against the source.
    selected.extend(
        manual_money_candidate(
            source,
            workbook,
            ManualMoneySelection(
                sheet=item["sheet"],
                row=item["row"],
                column=item["column"],
                start=item["start"],
                end=item["end"],
                value=item["value"],
            ),
        )
        for item in accepted
        if item["label"] == "amount" and item["id"].startswith("money:manual:")
    )
    protected = {
        Decimal(str(item["normalized_amount"])) for item in selected if item.get("normalized_amount") is not None
    }
    protected.update(Decimal(str(item["source_value"])) for item in selected if item["source_type"] == "n")
    package = MoneyPackage(source)
    report = package.build(plan.cells, _money_replacement_ranges(accepted, plan), protected_values=protected)
    selected_rows = {(item["sheet"], item["row"]) for item in selected}
    for item in original["candidates"]:
        if item["id"] in selected_ids:
            continue
        fixed_total = item["role"] == "total" and item["source_type"] == "n"
        fixed_vat = item["role"] == "vat_amount" and (item["sheet"], item["row"]) in selected_rows
        if fixed_total or fixed_vat:
            package.block(
                f"{item['sheet']}!{item['cell']}",
                "Непринятый итог или НДС сохранён константой. Его зависимость от скрываемой суммы нельзя проверить. Маскируйте его явно либо используйте исходную проверяемую формулу.",
            )
    if package.blockers:
        report["status"] = "blocked"
    return package, plan, report


def _money_replacement_ranges(
    accepted: list[XlsxProposal], plan: _MaskPlan
) -> dict[tuple[str, str], list[tuple[int, int, str]]]:
    result: dict[tuple[str, str], list[tuple[int, int, str]]] = defaultdict(list)
    for item in accepted:
        result[(item["sheet"], item["cell"])].append((item["start"], item["end"], plan.markers[item["id"]]))
    return result


def xlsx_money_export_impact(
    source: bytes,
    decisions: list[dict[str, object]],
    masker: RuleBasedMasker,
    assignments: Sequence[XlsxReviewAssignment] = (),
    *,
    money_review: MoneyExportReview | None = None,
    selected_types: tuple[str, ...] | None = None,
    analysis_id: str | None = None,
) -> dict[str, object]:
    """Explain confirmed changes and conservative refusals before producing files."""
    validate_analysis(source, "xlsx", selected_types, analysis_id, [item.model_dump() for item in assignments])
    _validate_selected_assignments(assignments, selected_types)
    if selected_types is not None and "amount" not in selected_types and money_review is not None:
        raise ValueError("Суммы не входят в выбранный набор типов.")
    masker = scoped_masker(masker, selected_types)
    workbook = load_workbook(BytesIO(source), data_only=False, read_only=False)
    legacy = _resolve_review(workbook, decisions, masker, assignments, preview=True)
    legacy = [item for item in legacy if item["decision"] == "accepted"]
    money = resolve_money_export(source, workbook, money_review, preview=True)
    if not money:
        return {"status": "ready", "cells": [], "charts": [], "blockers": [], "copies": [], "limitations": []}
    accepted = merge_export_ranges(legacy, money)
    _package, _plan, report = _prepare_money_package(source, workbook, accepted)
    original = review_money_with_manual(source, workbook, money_review.manual if money_review else [])
    chosen = {item["id"] for item in money}
    matching = {
        (item.get("normalized_amount"), item.get("currency")): item
        for item in original["candidates"]
        if item["id"] in chosen and item.get("normalized_amount") is not None
    }
    copies = []
    raw_matching = {
        (item.get("source_value"), item.get("currency")): item
        for item in original["candidates"]
        if item["id"] in chosen
    }
    for item in original["candidates"]:
        first = matching.get((item.get("normalized_amount"), item.get("currency")))
        if first is None:
            first = raw_matching.get((item.get("source_value"), item.get("currency")))
        if first is not None and item["id"] not in chosen:
            copies.append(
                {
                    "sheet": item["sheet"],
                    "cell": item["cell"],
                    "start": item["start"],
                    "end": item["end"],
                    "source_sheet": first["sheet"],
                    "source_cell": first["cell"],
                    "reason": "Непринятое вхождение того же номинала. Проверьте, не является ли оно копией скрываемой суммы.",
                }
            )
    report["copies"] = copies
    return report


def _export_masked_workbook(
    workbook: Workbook, accepted: list[XlsxProposal], *, allow_amounts: bool = False
) -> tuple[bytes, MaskKeys, list[dict[str, str]]]:
    plan = _mask_plan(workbook, accepted, allow_amounts=allow_amounts)
    for (sheet_name, coordinate), masked in plan.cells.items():
        cell = workbook[sheet_name][coordinate]
        cell.value = masked
        cell.data_type = "s"
    output = BytesIO()
    workbook.save(output)
    if allow_amounts:
        verified = load_workbook(BytesIO(output.getvalue()), data_only=False, read_only=False)
        if any(verified[sheet][coordinate].value != value for (sheet, coordinate), value in plan.cells.items()):
            raise ValueError("Money export cell verification failed")
    return output.getvalue(), plan.keys, [{"label": item["label"], "text": item["text"]} for item in accepted]


def mask_xlsx_in_memory(source: bytes, masker: RuleBasedMasker) -> tuple[bytes, MaskKeys, list[dict[str, str]]]:
    """Mask the same detections as review, accepting every proposal."""
    workbook = load_workbook(BytesIO(source), data_only=False, read_only=False)
    result, keys, entities = _export_masked_workbook(workbook, _proposals(workbook, masker))
    result, keys = mask_core_metadata(source, result, keys, "xlsx")
    return result, keys, entities


def _restored_number(value: str) -> int | float | None:
    if _XL_INTEGER.fullmatch(value):
        return int(value)
    if _XL_NUMBER.fullmatch(value):
        number = float(value)
        if isfinite(number):
            return number
    return None


def unmask_xlsx_in_memory(source: bytes, placeholders: dict[str, str], *, keys_yaml: str = "") -> bytes:
    """Restore cell values and known numeric types without evaluating formulas."""
    source, keys_yaml = unbind_variant(source, keys_yaml)
    source, keys_yaml, metadata = unwrap_core_metadata(source, keys_yaml, "xlsx")
    monetary = restore_money_package(source, keys_yaml)
    if monetary is not None:
        return restore_core_metadata(monetary, metadata)
    numeric_cells = {(int(sheet), coordinate): masked for sheet, coordinate, masked in _NUMERIC_KEY.findall(keys_yaml)}
    workbook = load_workbook(BytesIO(source), data_only=False, read_only=False)
    for sheet_index, worksheet in enumerate(workbook.worksheets):
        for row in worksheet.iter_rows():
            for cell in row:
                value = _text_cell(cell)
                if value is None:
                    continue
                restored = unmask_text(value, placeholders)
                if restored == value:
                    continue
                coordinate = (sheet_index, cell.coordinate)
                number = _restored_number(restored) if numeric_cells.get(coordinate) == value else None
                if number is not None:
                    cell.value = number
                else:
                    cell.value = restored
                    cell.data_type = "s"
    output = BytesIO()
    workbook.save(output)
    return restore_core_metadata(output.getvalue(), metadata)


def _validate_selected_assignments(assignments: Sequence[XlsxReviewAssignment], labels: tuple[str, ...] | None) -> None:
    if labels is not None and any(item.label not in labels for item in assignments):
        raise ValueError("Ручное назначение относится к отключённому типу данных.")


def locate_xlsx_manual_money(
    source: bytes,
    selection: ManualMoneySelection,
    assignments: Sequence[XlsxReviewAssignment],
    selected_types: tuple[str, ...] | None,
    analysis_id: str | None,
) -> dict[str, object]:
    validate_analysis(source, "xlsx", selected_types, analysis_id, [item.model_dump() for item in assignments])
    if selected_types is None or "amount" not in selected_types:
        raise ManualMoneySelectionError("Включите тип «Суммы» на шаге 1 и выполните анализ оригинала.")
    workbook = load_workbook(BytesIO(source), data_only=False, read_only=False)
    candidate = manual_money_candidate(source, workbook, selection)
    for existing in review_money(source, workbook)["candidates"]:
        if all(existing[k] == candidate[k] for k in ["sheet", "cell", "start", "end"]):
            return existing
    return candidate
