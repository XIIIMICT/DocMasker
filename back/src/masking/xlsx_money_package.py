"""Surgical SpreadsheetML writes for the single confirmed Office document."""

from __future__ import annotations

from copy import deepcopy

from .ooxml.package import etree

_S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_SPACE = "{http://www.w3.org/XML/1998/namespace}space"


def replace_cell(
    cell: etree._Element, value: str, spans: list[tuple[int, int, str]], shared: etree._Element | None
) -> None:
    """Replace selected ranges from the end across rich-text runs, preserving typography outside them."""
    kind = cell.get("t", "n")
    if kind == "s":
        if shared is None:
            raise ValueError("unsupported_workbook")
        content = deepcopy(shared[int(cell.findtext(f"{{{_S}}}v", ""))])
        content.tag = f"{{{_S}}}is"
    elif kind == "inlineStr":
        content = cell.find(f"{{{_S}}}is")
    else:
        content = etree.Element(f"{{{_S}}}is")
        etree.SubElement(content, f"{{{_S}}}t").text = value
    if kind in {"inlineStr", "s"}:
        positions = []
        offset = 0
        for node in content.iter(f"{{{_S}}}t"):
            length = len(node.text or "")
            positions.append((offset, offset + length, node))
            offset += length
        # Both the ranges and the runs are ordered. Walk each once even in a large rich text cell.
        last = len(positions) - 1
        for start, end, placeholder in reversed(spans):
            while last >= 0 and positions[last][0] >= end:
                last -= 1
            index = last
            while index >= 0 and positions[index][1] > start:
                left, right, node = positions[index]
                if left != right:
                    text = node.text or ""
                    node.text = (
                        text[: max(0, start - left)]
                        + (placeholder if left <= start else "")
                        + text[min(right - left, end - left) :]
                    )
                    node.set(_SPACE, "preserve")
                index -= 1
            last = index + 1
        if "".join(node.text or "" for _, _, node in positions) != value:
            raise ValueError("invalid_span")
    for child in list(cell):
        cell.remove(child)
    cell.set("t", "inlineStr")
    cell.append(content)


def refresh_formulas(workbook: etree._Element) -> None:
    """Invalidate caches without recalculating prices, totals or formula dependencies on the server."""
    properties = workbook.find(f"{{{_S}}}calcPr")
    if properties is None:
        properties = etree.SubElement(workbook, f"{{{_S}}}calcPr")
    properties.set("fullCalcOnLoad", "1")
    properties.set("forceFullCalc", "1")
    properties.set("calcMode", "auto")
