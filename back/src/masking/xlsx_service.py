"""Generate typed cell proposals for the Office review and plan exact, in-place rewrites."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from .mapping import MaskKeys, ensure_no_marker_collision
from .review_types import analysis_context, scoped_masker
from .rule_based import PERSON, PHONE, Entity
from .schemas import MaskedEntity
from .service import mask_text
from .xlsm_input import MAX_PROPOSAL_TEXT, MAX_REVIEW_CELLS
from .xlsx_money import _hidden, review_money
from .xlsx_money_export import group_accepted_ranges

if TYPE_CHECKING:
    from openpyxl.cell.cell import Cell
    from openpyxl.workbook.workbook import Workbook

    from .rule_based import RuleBasedMasker


_HEADER_SUFFIX = (
    r"(?: (?:сотрудника|работника|клиента|контрагента|организации|поставщика|получателя|плательщика|"
    r"физлица|юрлица|физического лица|юридического лица))?(?:\s*\([a-zа-яё .-]+\))?"
)
_COLUMN_HEADERS = {
    PERSON: re.compile(rf"(?:ф\.? ?и\.? ?о\.?|фамилия(?:, ?| / | )имя(?:, ?| / | )отчество){_HEADER_SUFFIX}"),
    "bank_details": re.compile(rf"(?:номер )?инн(?:\s*/\s*кпп)?{_HEADER_SUFFIX}"),
    "snils": re.compile(rf"(?:номер )?снилс{_HEADER_SUFFIX}"),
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

_ZERO_PADDED_FORMAT = re.compile(r"0{2,15}")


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
                    matches.append(Entity(PERSON, full_name.text, start, end))
        return text, matches
    return "", []


def _proposals(workbook: Workbook, masker: RuleBasedMasker) -> list[dict[str, Any]]:
    proposals: list[dict[str, Any]] = []
    proposed_text = 0
    for sheet_index, worksheet in enumerate(workbook.worksheets):
        column_labels: dict[int, str] = {}
        # The Office preflight bounds the sum of all worksheet rectangles and merges.
        rows = iter(worksheet.iter_rows())
        row = next(rows, ())
        while row:
            following_row = next(rows, ())
            populated = [(column, cell) for column, cell in enumerate(row, 1) if cell.value not in (None, "")]
            row = following_row
            if not populated:
                column_labels.clear()
                continue
            headers = {
                column: label
                for column, cell in populated
                if (text := _text_cell(cell)) is not None and (label := _column_header(text)) is not None
            }
            row_markers, row_names = _row_name_fields(populated, headers, column_labels, following_row)
            column_labels.update((column, label) for column, label in headers.items() if column not in row_markers)
            for column, cell in populated:
                label = None if column in headers else PERSON if column in row_names else column_labels.get(column)
                value, matches = _cell_matches(cell, label, masker)
                proposed_text += len(matches) * len(value)
                if proposed_text > MAX_PROPOSAL_TEXT or len(proposals) + len(matches) > MAX_REVIEW_CELLS:
                    raise ValueError("unreviewable_content")
                for entity in sorted(matches, key=lambda match: match.start):
                    identity = f"{sheet_index}:{cell.coordinate}:{entity.start}:{entity.end}:{entity.label}"
                    proposals.append(
                        {
                            "id": hashlib.sha256(identity.encode()).hexdigest(),
                            "sheet": worksheet.title,
                            "cell": cell.coordinate,
                            "row": cell.row,
                            "column": column,
                            "value": value,
                            "text": entity.text,
                            "label": entity.label,
                            "detail_kind": entity.detail_kind,
                            "start": entity.start,
                            "end": entity.end,
                            "decision": "pending",
                            "hidden": _hidden(worksheet, cell),
                        }
                    )
    return proposals


def review_xlsx_in_memory(
    source: bytes, workbook: Workbook, masker: RuleBasedMasker, selected_types: tuple[str, ...]
) -> dict[str, Any]:
    # Amounts have a separate, precision-preserving pass over the raw numeric lexemes.
    labels = tuple(label for label in selected_types if label != "amount")
    proposals = _proposals(workbook, scoped_masker(masker, labels)) if labels else []
    money = review_money(source, workbook) if "amount" in selected_types else None
    sheets = [
        {"name": sheet.title, "row_count": sheet.max_row, "column_count": sheet.max_column, "state": sheet.sheet_state}
        for sheet in workbook.worksheets
    ]
    return {
        "proposals": proposals,
        "sheets": sheets,
        "money_review": money,
        "analysis": analysis_context(source, "xlsx", selected_types),
    }


@dataclass
class MaskPlan:
    cells: dict[tuple[str, str], str]
    keys: MaskKeys
    spans: dict[tuple[str, str], list[tuple[int, int, str]]]


def mask_plan(blocks: list[dict], accepted: list[dict]) -> MaskPlan:
    """Assign placeholders in source order, independent of the order of browser edits."""
    by_cell = group_accepted_ranges(accepted)
    replacements = {}
    keys = MaskKeys()
    cells: dict[tuple[str, str], str] = {}
    for block in blocks:
        if not (items := by_cell.get(block["part"])):
            continue
        spans = [
            MaskedEntity(label=item["label"], text=item["text"], start=item["start"], end=item["end"], score=1.0)
            for item in items
        ]
        key = (block["sheet"], block["cell"])
        cells[key] = mask_text(block["text"], spans, keys)
        replacements[key] = [
            (item["start"], item["end"], keys.placeholder(item["label"], item["text"])) for item in items
        ]
    ensure_no_marker_collision((block["text"] for block in blocks), keys.placeholders())
    return MaskPlan(cells, keys, replacements)
