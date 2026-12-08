"""Validate opt-in monetary export decisions against the immutable workbook."""

from __future__ import annotations

import hashlib
from decimal import Decimal
from typing import TYPE_CHECKING, Literal

from pydantic import BaseModel, ConfigDict, Field

from .xlsx_manual_money import ManualMoneySelection, review_money_with_manual

if TYPE_CHECKING:
    from openpyxl.workbook.workbook import Workbook

    from .xlsx_service import XlsxProposal


class _Candidate(BaseModel):
    id: str
    sheet: str
    cell: str
    row: int
    column: int
    source_value: str
    source_type: str
    text: str
    start: int
    end: int


class XlsxMoneyDecisionError(ValueError):
    """Public, value-free explanation of an invalid source-bound money decision."""


class MoneyExportDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    decision: Literal["accepted", "rejected", "pending"]


class MoneyExportReview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_sha256: str
    decisions: list[MoneyExportDecision]
    manual: list[ManualMoneySelection] = Field(default_factory=list, max_length=1000)


def resolve_money_export(
    source: bytes,
    workbook: Workbook,
    payload: MoneyExportReview | None,
    *,
    preview: bool,
) -> list[XlsxProposal]:
    """Recompute complete candidates; trust neither supplied text nor coordinates."""
    if payload is None:
        return []
    if not hashlib.sha256(source).hexdigest() == payload.source_sha256:
        raise XlsxMoneyDecisionError("Исходная книга изменилась. Выполните поиск и проверку сумм заново.")
    report = review_money_with_manual(source, workbook, payload.manual)
    candidates = {candidate.id: candidate for candidate in map(_Candidate.model_validate, report["candidates"])}
    decisions = {item.id: item.decision for item in payload.decisions}
    if len(decisions) != len(payload.decisions) or decisions.keys() != candidates.keys():
        raise XlsxMoneyDecisionError("Набор решений по суммам неполный или устарел. Повторите проверку книги.")
    if not preview and "pending" in decisions.values():
        raise XlsxMoneyDecisionError("Остались суммы на проверке. Примите или отклоните каждое предложение.")
    result: list[XlsxProposal] = []
    for candidate_id, item in candidates.items():
        decision = decisions[candidate_id]
        if decision != "accepted":
            continue
        cell = workbook[item.sheet][item.cell]
        # A numeric replacement covers its entire original lexical value. The
        # parser excludes formula owners and all array/dataTable followers.
        if item.source_type == "n":
            if cell.data_type != "n" or Decimal(str(cell.value)) != Decimal(item.source_value):
                raise XlsxMoneyDecisionError(
                    "Точность исходной числовой ячейки не поддерживается для обратимого маскирования."
                )
        elif cell.value != item.source_value:
            raise XlsxMoneyDecisionError("Исходный текст суммы изменился. Повторите проверку книги.")
        if item.source_value[item.start : item.end] != item.text:
            raise XlsxMoneyDecisionError("Границы суммы не совпадают с исходной ячейкой. Повторите проверку книги.")
        result.append(
            {
                "id": candidate_id,
                "sheet": item.sheet,
                "cell": item.cell,
                "row": item.row,
                "column": item.column,
                "value": item.source_value,
                "text": item.text,
                "label": "amount",
                "detail_kind": None,
                "dictionary_match": False,
                "start": item.start,
                "end": item.end,
                "decision": decision,
                "assigned": False,
            }
        )
    return result


def merge_export_ranges(legacy: list[XlsxProposal], money: list[XlsxProposal]) -> list[XlsxProposal]:
    """Refuse conflicts atomically, retaining independent occurrence decisions."""
    combined = legacy + money
    last_end: dict[tuple[str, str], int] = {}
    for item in sorted(combined, key=lambda entry: (entry["sheet"], entry["cell"], entry["start"])):
        key = item["sheet"], item["cell"]
        if item["start"] < last_end.get(key, 0):
            raise XlsxMoneyDecisionError(
                "Конфликт: принятая сумма пересекается с другой маской в ячейке. Отклоните одну из пересекающихся находок."
            )
        last_end[key] = item["end"]
    return combined
