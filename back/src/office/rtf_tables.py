"""Bounded grid accounting for RTF and WordprocessingML, in the Office child."""

from __future__ import annotations

from dataclasses import replace
from typing import TYPE_CHECKING, NoReturn

from src.masking.rtf_extensions import CellSpan, TextLayer
from src.office.errors import OfficeContentError

if TYPE_CHECKING:
    from collections.abc import Callable

    from src.masking.ooxml.package import etree

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
MERGE = frozenset({"clmgf", "clmrg", "clvmgf", "clvmrg"})


def reject() -> NoReturn:
    code = "unsupported_rtf"
    raise OfficeContentError(code)


class Grid:
    """One rectangular table, with a single optional inner table per parent cell."""

    def __init__(self) -> None:
        self.layers: list[TextLayer] = []
        self.row = 0
        self.column = 0
        self.width = 0
        self.starts: set[int] = set()
        self.vertical: dict[int, int] = {}
        self.continued: set[int] = set()
        self.inner: list[TextLayer] = []

    def cell(self, text: str, span: int, vertical: str) -> None:
        if not 1 <= span <= 128 or self.column + span > 128 or len(self.layers) >= 4096:
            reject()
        col = self.column
        self.column += span
        if vertical == "continue":
            if text or col not in self.vertical:
                reject()
            i = self.vertical[col]
            layer = self.layers[i]
            cell = layer.cell
            if not cell or cell.column_span != span:
                reject()
            self.layers[i] = replace(layer, cell=replace(cell, row_span=cell.row_span + 1))
            self.continued.add(i)
            return
        if vertical == "restart":
            self.starts.add(len(self.layers))
            self.vertical[col] = len(self.layers)
            self.continued.add(len(self.layers))
        elif vertical:
            reject()
        self.layers.append(TextLayer("body", CellSpan((), 0, self.row, col, 1, span), text))

    def end_row(self) -> None:
        if self.column == 0 or (self.width and self.width != self.column) or self.row >= 1024:
            reject()
        self.width = self.column
        self.column = 0
        self.row += 1
        self.vertical = {c: i for c, i in self.vertical.items() if i in self.continued}
        self.continued.clear()

    def nested(self, col: int, prefix: str, values: list[str], inner_row: int) -> None:
        if not 1 <= len(values) <= 128 or len(self.inner) + len(values) > 4096:
            reject()
        ancestors = ((0, self.row, col),)
        # Bind the insertion point within the parent as well as child text.
        if not inner_row:
            self.inner.append(TextLayer("body", CellSpan(ancestors, 0, 0, 0, 1, len(values)), prefix))
        else:
            previous = self.inner[-1].cell
            if previous is None or previous.column + 1 != len(values):
                reject()
        for index, text in enumerate(values):
            self.inner.append(TextLayer("body", CellSpan(ancestors, 1, inner_row, index, 1, 1), text))

    def finish(self) -> tuple[TextLayer, ...]:
        if any(t.cell and t.cell.row_span == 1 for i, t in enumerate(self.layers) if i in self.starts):
            reject()
        return tuple(self.layers + self.inner)

    def source_row(self, flags: list[str], texts: list[str]) -> tuple[str, ...]:
        if len(flags) != len(texts):
            reject()
        i = 0
        values = []
        while i < len(texts):
            flag = flags[i]
            span = 1
            if flag == "clmgf":
                while i + span < len(texts) and flags[i + span] == "clmrg":
                    if texts[i + span]:
                        reject()
                    span += 1
                if span == 1:
                    reject()
            elif flag == "clmrg":
                reject()
            self.cell(texts[i], span, {"clvmgf": "restart", "clvmrg": "continue"}.get(flag, ""))
            values.append(texts[i])
            i += span
        self.end_row()
        return tuple(values)


def docx_grid(
    body: etree._Element, read: Callable[[etree._Element], str], canonical: Callable[[str], str]
) -> tuple[TextLayer, ...]:
    grid = Grid()
    tables = body.findall(_W + "tbl")
    if len(tables) != 1:
        reject()
    table = tables[0]
    for row in table.findall(_W + "tr"):
        for cell in row.findall(_W + "tc"):
            props = cell.find(_W + "tcPr")
            if props is None or props.find(_W + "hMerge") is not None:
                reject()
            span = props.find(_W + "gridSpan")
            width = span.get(_W + "val", "") if span is not None else "1"
            if not width.isascii() or not width.isdigit() or len(width) > 3:
                reject()
            merge = props.find(_W + "vMerge")
            direction = merge.get(_W + "val", "continue") if merge is not None else ""
            nested = cell.findall(_W + "tbl")
            if nested:
                rows = nested[0].findall(_W + "tr")
                if len(nested) != 1 or not rows or direction or width != "1":
                    reject()
                if any(nested[0].find(".//" + _W + tag) is not None for tag in ("tbl", "vMerge", "hMerge", "gridSpan")):
                    reject()
                prefix = canonical(" ".join(read(p) for p in list(cell)[: cell.index(nested[0])] if p.tag == _W + "p"))
                for n, inner_row in enumerate(rows):
                    values = [
                        canonical(" ".join(read(p) for p in c.iter(_W + "p"))) for c in inner_row.findall(_W + "tc")
                    ]
                    if len(values) != len(nested[0].findall(_W + "tblGrid/" + _W + "gridCol")):
                        reject()
                    grid.nested(grid.column, prefix, values, n)
            text = canonical(" ".join(read(p) for p in cell.iter(_W + "p")))
            grid.cell(text, int(width), direction)
        grid.end_row()
    if grid.width != len(table.findall(_W + "tblGrid/" + _W + "gridCol")):
        reject()
    return grid.finish()
