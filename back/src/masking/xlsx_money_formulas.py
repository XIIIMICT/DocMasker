"""Bounded reference inspection for Office exports. No workbook code is executed."""

from __future__ import annotations

import re
from typing import Literal

from openpyxl.formula.tokenizer import Tokenizer, TokenizerError
from openpyxl.utils import FORMULAE
from openpyxl.utils.cell import range_boundaries

_FIXED_RANGE = re.compile(r"\$[A-Za-z]{1,3}\$[1-9][0-9]{0,6}(?::\$[A-Za-z]{1,3}\$[1-9][0-9]{0,6})?")
_DANGEROUS = {
    "INDIRECT",
    "OFFSET",
    "WEBSERVICE",
    "HYPERLINK",
    "RTD",
    "IMAGE",
    "STOCKHISTORY",
    "CALL",
    "EXEC",
    "REGISTER",
    "CUBEMEMBER",
    "CUBEVALUE",
}


def formula_references(
    formula: str,
    current_sheet: str,
    names: dict[str, str],
    sheets: set[str],
    *,
    origin: Literal["cell", "definition", "rule"] = "cell",
) -> list[tuple[str, tuple[int, int, int, int]]]:
    """Expand named ranges once per definition and reject indirect or unbounded references."""
    references = []
    stack = [(formula, frozenset[str]())]
    visited: set[str] = set()
    budget = 4096
    while stack:
        expression, path = stack.pop()
        if len(expression) > 8193 or len(path) > 32:
            raise ValueError("unsupported_formula")
        try:
            tokens = Tokenizer(expression).items
        except (TokenizerError, IndexError) as error:
            raise ValueError("unsupported_formula") from error
        budget -= len(tokens)
        if not tokens or budget < 0:
            raise ValueError("unsupported_formula")
        for token in tokens:
            if token.type == "FUNC" and token.subtype == "OPEN":
                function = token.value[:-1].upper()
                if function not in FORMULAE or function in _DANGEROUS:
                    raise ValueError("unsupported_formula")
            if token.type != "OPERAND" or token.subtype != "RANGE":
                continue
            value = token.value
            if value in names:
                if value in path:
                    raise ValueError("unsupported_formula")
                if value not in visited:
                    stack.append(("=" + names[value].lstrip("="), path | {value}))
                    visited.add(value)
                continue
            if any(char in value for char in "[]"):
                raise ValueError("unsupported_formula")
            sheet, address = current_sheet, value
            if "!" in value:
                sheet, address = value.rsplit("!", 1)
                if sheet.startswith("'") and sheet.endswith("'"):
                    sheet = sheet[1:-1].replace("''", "'")
            if sheet not in sheets or ":" in sheet:
                raise ValueError("unsupported_formula")
            # A relative name or a rule copied across a range can resolve to
            # different cells at each point of use. Only fixed inputs are safe.
            if (path or origin != "cell") and not _FIXED_RANGE.fullmatch(address):
                raise ValueError("unsupported_formula")
            if (path or origin == "definition") and "!" not in value:
                raise ValueError("unsupported_formula")
            left, top, right, bottom = range_boundaries(address)
            if (
                left is None
                or top is None
                or right is None
                or bottom is None
                or not 1 <= left <= right <= 16384
                or not 1 <= top <= bottom <= 1048576
            ):
                raise ValueError("unsupported_formula")
            references.append((sheet, (left, top, right, bottom)))
    return references
