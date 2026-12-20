"""Validate exact manual amounts inside already inspected workbook cells."""

import re
from decimal import Decimal

from .money import detect_money
from .review_ranges import validate_source_range


def validate_manual_selection(value: str, start: int, end: int, *, numeric: bool, amount: bool) -> None:
    """Numeric storage may only be replaced whole. Text amounts need an unambiguous parse."""
    validate_source_range(value, start, end)
    if numeric:
        if start or end != len(value) or not Decimal(value).is_finite():
            raise ValueError("pending_decisions")
        return
    if not amount:
        return
    text = value[start:end]
    if any(m.start == 0 and m.end == len(text) and m.canonical is not None for m in detect_money(text)):
        return
    if not re.fullmatch(r"[+−-]?(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,]\d{1,2})?", text):
        raise ValueError("pending_decisions")
