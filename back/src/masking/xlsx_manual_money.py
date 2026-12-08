"""Source-bound manual monetary selections sharing the normal export pipeline."""

import hashlib
import json
import re
from decimal import Decimal
from typing import TYPE_CHECKING

from pydantic import BaseModel, ConfigDict, Field

from .money import detect_money
from .review_ranges import validate_source_range
from .xlsx_money import MoneyReview, _base, _Context, _format, _raw_cells, review_money

if TYPE_CHECKING:
    from openpyxl.workbook.workbook import Workbook


class ManualMoneySelectionError(ValueError):
    """Value-free public validation error for a manual amount."""


class ManualMoneySelection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sheet: str
    row: int = Field(ge=1, le=1048576)
    column: int = Field(ge=1, le=16384)
    start: int = Field(default=0, ge=0)
    end: int | None = Field(default=None, ge=1)
    value: str | None = None


def manual_money_candidate(source: bytes, workbook: Workbook, selection: ManualMoneySelection) -> dict[str, object]:
    if selection.sheet not in workbook.sheetnames:
        raise ManualMoneySelectionError("Лист исходной книги не найден.")
    sheet = workbook[selection.sheet]
    if selection.row > sheet.max_row or selection.column > sheet.max_column:
        raise ManualMoneySelectionError("Ячейка вне границ исходной книги.")
    cell = sheet.cell(selection.row, selection.column)
    raw = _raw_cells(source, workbook).get(selection.sheet, {}).get(cell.coordinate)
    if raw is None or raw.formula or cell.data_type not in {"s", "n", "inlineStr"} or cell.value is None:
        raise ManualMoneySelectionError(
            "Формулы, расчётные диапазоны и пустые ячейки нельзя назначать ручными суммами."
        )
    value = str(raw.value) if cell.data_type == "n" else str(cell.value)
    start, end = selection.start, selection.end if selection.end is not None else len(value)
    if selection.value is not None and selection.value != value:
        raise ManualMoneySelectionError("Исходная ячейка изменилась. Выделите сумму заново.")
    if selection.value is None and (start != 0 or end != len(value)):
        raise ManualMoneySelectionError("Для фрагмента нужен точный исходный текст ячейки.")
    validate_source_range(value, start, end)
    if cell.data_type == "n" and (start != 0 or end != len(value)):
        raise ManualMoneySelectionError("Числовая ячейка маскируется только целиком.")
    text = value[start:end]
    parsed = [m for m in detect_money(text) if m.start == 0 and m.end == len(text)]
    normalized = parsed[0].canonical if parsed else None
    if normalized is None and re.fullmatch(r"[+−-]?(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,]\d{1,2})?", text):
        normalized = str(Decimal(re.sub(r"[ \u00a0\u202f]", "", text).replace("−", "-").replace(",", ".")))
    if normalized is None and cell.data_type != "n":
        raise ManualMoneySelectionError(
            "Неоднозначная сумма. Выделите число с валютой или однозначной десятичной записью целиком."
        )
    fmt = _format(cell.number_format, Decimal(value) if cell.data_type == "n" else None)
    digest = hashlib.sha256(
        json.dumps([selection.sheet, selection.row, selection.column, start, end], ensure_ascii=False).encode()
    ).hexdigest()
    return {
        **_base(hashlib.sha256(source).hexdigest(), 0, sheet, cell, raw, _Context()),
        "id": f"money:manual:{hashlib.sha256(source).hexdigest()}:{digest}",
        "source_value": value,
        "kind": "amount",
        "text": text,
        "start": start,
        "end": end,
        "display_value": text,
        "locale": fmt.locale,
        "unit": None,
        "display_divisor": str(fmt.divisor),
        "normalized_amount": normalized if cell.data_type != "n" else None,
        "currency": parsed[0].currency if parsed else fmt.currency,
        "reason": "ручное выделение оператора",
        "decision": "pending",
        "warnings": ["Ручная сумма: проверьте границы, валюту и масштаб. Решение требует явного подтверждения."],
    }


def review_money_with_manual(source: bytes, workbook: Workbook, selections: list[ManualMoneySelection]) -> MoneyReview:
    report = review_money(source, workbook)
    known = {(c["sheet"], c["cell"], c["start"], c["end"]) for c in report["candidates"]}
    for selection in selections:
        candidate = manual_money_candidate(source, workbook, selection)
        location = candidate["sheet"], candidate["cell"], candidate["start"], candidate["end"]
        if location in known:
            raise ManualMoneySelectionError("Этот фрагмент суммы уже найден. Используйте существующую карточку.")
        known.add(location)
        report["candidates"].append(candidate)
    return report
