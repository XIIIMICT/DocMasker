"""Document review uses exact paragraph text and source-relative Word run locators."""

from __future__ import annotations

import re
from bisect import bisect_right
from dataclasses import dataclass
from itertools import accumulate
from typing import TYPE_CHECKING, Any

from .containers import _closest_paragraph, _Container, _rewrite_container, _TextRef
from .inventory import _PARAGRAPH_TAG, _TEXT_TAGS, W, _local

if TYPE_CHECKING:
    from collections.abc import Iterator

    from lxml import etree  # ty: ignore[missing-module-member]

    from src.masking.rule_based import RuleBasedMasker

_TEXT = f"{{{W}}}t"
_CONTROLS = {f"{{{W}}}tab": "\t", f"{{{W}}}br": "\n", f"{{{W}}}cr": "\n"}


class _ReviewRef(_TextRef):
    """Keep Word layout characters in the source coordinate space, including across runs."""

    def get(self) -> str:
        return _CONTROLS.get(self.element.tag, self.element.text or "")

    def set(self, value: str) -> None:
        if self.element.tag in _CONTROLS:
            self.element.tag = _TEXT
            self.element.attrib.clear()
        if value and (value[0].isspace() or value[-1].isspace()):
            self.element.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
        self.element.text = value


@dataclass(slots=True)
class ReviewParagraph(_Container):
    paragraph_index: int
    amount_context: str
    amount_table_context: str

    def block(self, index: int) -> dict[str, Any]:
        return {
            "part": self.part_name,
            "category": self.category,
            "container_index": index,
            "paragraph_index": self.paragraph_index,
            "text": self.text(),
        }

    def propose(self, index: int, text: str, masker: RuleBasedMasker) -> Iterator[dict[str, Any]]:
        ends = list(accumulate(len(ref.get()) for ref in self.refs))
        for entity in masker.detect(
            text, prefilter=True, amount_context=self.amount_context, amount_table_context=self.amount_table_context
        ):
            yield {
                "id": f"{self.part_name}:{index}:{entity.start}:{entity.end}:{entity.label}",
                "part": self.part_name,
                "category": self.category,
                "container_index": index,
                "paragraph_index": self.paragraph_index,
                "container_text": text,
                "label": entity.label,
                "text": entity.text,
                "start": entity.start,
                "end": entity.end,
                "node_ranges": _node_ranges(ends, entity.start, entity.end),
                "mask_ranges": [
                    {"start": start, "end": end} for start, end in (entity.mask_ranges or ((entity.start, entity.end),))
                ],
                "checksum_valid": entity.checksum_valid,
                "context_found": entity.context_found,
                "detail_kind": entity.detail_kind,
                "money_reason": entity.money_reason,
                "money_role": entity.money_role,
                "money_status": entity.money_status,
                "money_canonical": entity.money_canonical,
                "money_currency": entity.money_currency,
                "money_warning": entity.money_warning,
            }

    def replace(self, spans: list[tuple[int, int, str]]) -> str:
        text = self.text()
        pieces = []
        cursor = 0
        for start, end, placeholder in spans:
            pieces.extend((text[cursor:start], placeholder))
            cursor = end
        pieces.append(text[cursor:])
        _rewrite_container(self, spans)
        return "".join(pieces)


def paragraphs(root: etree._Element, part_name: str, category: str, *, amounts: bool = False) -> list[ReviewParagraph]:
    # Hold the paragraph elements themselves as keys. Python object identities
    # of unreferenced lxml wrappers can be recycled during a tree walk.
    grouped: dict[etree._Element, list[_TextRef]] = {}
    ordinals = {paragraph: i for i, paragraph in enumerate(root.iter(_PARAGRAPH_TAG))}
    for element in root.iter():
        if element.tag != _TEXT and element.tag not in _CONTROLS:
            continue
        if _in_deleted_revision(element):
            continue
        parent = _closest_paragraph(element)
        if parent is None:
            continue
        if element.tag != _TEXT and element.getparent().tag != f"{{{W}}}r":
            continue  # Tab stops in paragraph properties are not source text.
        if element.tag != _TEXT or element.text:
            grouped.setdefault(parent, []).append(_ReviewRef(element))

    headings = _paragraph_amount_context(root) if amounts else {}
    return [
        ReviewParagraph(refs, part_name, category, ordinals[paragraph], *headings.get(paragraph, ("", "")))
        for paragraph, refs in grouped.items()
    ]


def _in_deleted_revision(element: etree._Element) -> bool:
    current: etree._Element | None = element
    while current is not None:
        if isinstance(current.tag, str) and (
            _local(current.tag) in {"del", "moveFrom", "delText"} or _local(current.tag).endswith("Change")
        ):
            return True
        current = current.getparent()
    return False


def _paragraph_amount_context(root: etree._Element) -> dict[etree._Element, tuple[str, str]]:
    """Map simple, unmerged table data-cell paragraphs to their column heading."""
    contexts: dict[etree._Element, tuple[str, str]] = {}

    def row_text(cells: list[etree._Element]) -> list[str]:
        values: list[str] = []
        for cell in cells:
            pieces: list[str] = []
            for paragraph in (item for item in cell.iter() if item.tag == _PARAGRAPH_TAG):
                for descendant in paragraph.iter():
                    if descendant.tag not in _TEXT_TAGS or not descendant.text:
                        continue
                    if _in_deleted_revision(descendant):
                        continue
                    pieces.append(descendant.text)
            values.append(" ".join("".join(pieces).split()))
        return values

    def shifted_row(row: etree._Element) -> bool:
        return any(
            element.tag in {f"{{{W}}}gridBefore", f"{{{W}}}gridAfter"}
            for properties in row
            if properties.tag == f"{{{W}}}trPr"
            for element in properties.iter()
        )

    for table in root.iter(f"{{{W}}}tbl"):
        if next(table.iterancestors(f"{{{W}}}tbl"), None) is not None:
            continue
        if any(
            element.tag in {f"{{{W}}}gridSpan", f"{{{W}}}hMerge", f"{{{W}}}vMerge"}
            or (element.tag == f"{{{W}}}tbl" and element is not table)
            for element in table.iter()
        ):
            continue
        rows = [child for child in table if child.tag == f"{{{W}}}tr"]
        if len(rows) < 2:
            continue
        row_cells = [[child for child in row if child.tag == f"{{{W}}}tc"] for row in rows]
        if not row_cells[0]:
            continue
        first_row = row_cells[0]
        header_values: list[list[str]] = []
        for row_index, header_row in enumerate(row_cells[:2]):
            if shifted_row(rows[row_index]) or len(header_row) != len(first_row):
                break
            texts = row_text(header_row)
            if row_index > 0 and (
                any(re.search(r"\d", value) for value in texts)
                or not any(
                    re.search(r"(?i)цена|сумм|стоимост|итого|всего|ндс|кол-?во|количество", value) for value in texts
                )
            ):
                break
            header_values.append(texts)
        if not header_values:
            continue
        combined = [
            " ".join(row[index] for row in header_values if row[index]).strip() for index in range(len(first_row))
        ]
        monetary_columns = {
            index
            for index, value in enumerate(combined)
            if re.search(r"(?i)цена|сумм|стоимост|итого|всего|к оплате|ндс", value)
            and not re.search(r"(?i)%|ставк|кол-?во|количество|единиц|описани|номер|^№", value)
        }
        if not monetary_columns:
            continue
        table_context = " | ".join(value for value in combined if value)
        for source_row, row in zip(rows[len(header_values) :], row_cells[len(header_values) :], strict=True):
            if shifted_row(source_row) or len(row) != len(combined):
                continue
            for index in monetary_columns:
                for paragraph in row[index].iter(_PARAGRAPH_TAG):
                    contexts[paragraph] = (combined[index], table_context)
    return contexts


def _node_ranges(ends: list[int], start: int, end: int) -> list[dict[str, int]]:
    """Only walk the runs covered by each proposal, even in a long split paragraph."""
    ranges = []
    index = bisect_right(ends, start)
    cursor = ends[index - 1] if index else 0
    while cursor < end:
        right = min(end, ends[index])
        ranges.append({"node_index": index, "start": max(start - cursor, 0), "end": right - cursor})
        cursor = right
        index += 1
    return ranges


def strip_review_history(root: etree._Element) -> None:
    """Remove tracked revisions and comment markers before final export."""
    remove_names = {
        "del",
        "delText",
        "trackRevisions",
        "rsids",
        "moveFrom",
        "commentRangeStart",
        "commentRangeEnd",
        "commentReference",
        "customXmlDelRangeStart",
        "customXmlDelRangeEnd",
        "customXmlInsRangeStart",
        "customXmlInsRangeEnd",
        "moveFromRangeStart",
        "moveFromRangeEnd",
        "moveToRangeStart",
        "moveToRangeEnd",
    }
    unwrap_names = {"ins", "moveTo"}
    for element in list(root.iter()):
        if element is root or not isinstance(element.tag, str):
            continue
        name = _local(element.tag)
        for attribute in list(element.attrib):
            if _local(attribute) in {"author", "initials"} or _local(attribute).startswith("rsid"):
                del element.attrib[attribute]
        parent = element.getparent()
        if parent is None:
            continue
        if name in remove_names or name.endswith("Change"):
            parent.remove(element)
        elif name in unwrap_names:
            index = parent.index(element)
            for child in list(element):
                element.remove(child)
                parent.insert(index, child)
                index += 1
            parent.remove(element)
