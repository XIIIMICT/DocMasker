"""Validate the small, data-only pagination subset of complex Word fields."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING

from src.masking.ooxml.inventory import W

if TYPE_CHECKING:
    from lxml import etree  # ty: ignore[missing-module-member]

_XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
_FIELD_CHAR = f"{{{W}}}fldChar"
_FIELD_CODE = f"{{{W}}}instrText"
_FIELD_TYPE = f"{{{W}}}fldCharType"
_PAGINATION_CODE = re.compile(r"(?:PAGE|NUMPAGES)(?:[ \t]+\\\*[ \t]+MERGEFORMAT)?", re.ASCII | re.IGNORECASE)
_DECIMAL_CACHE = re.compile(r"[0-9]{1,9}")
_STORY_ROOTS = {f"{{{W}}}hdr", f"{{{W}}}ftr"}


def _run_content(run: etree._Element) -> etree._Element | None:
    if run.tag != f"{{{W}}}r":
        return None
    children = list(run)
    if children and children[0].tag == f"{{{W}}}rPr":
        children = children[1:]
    if len(children) == 1 and not len(children[0]):
        return children[0]
    return None


def _marker(element: etree._Element, kind: str) -> bool:
    return element.tag == _FIELD_CHAR and dict(element.attrib) == {_FIELD_TYPE: kind} and not element.text


def _text_node(element: etree._Element, tag: str, pattern: re.Pattern[str]) -> bool:
    return (
        element.tag == tag
        and not (set(element.attrib) - {_XML_SPACE})
        and element.get(_XML_SPACE, "default") in {"default", "preserve"}
        and pattern.fullmatch((element.text or "").strip(" \t\r\n")) is not None
    )


def pagination_markers(root: etree._Element) -> set[etree._Element]:
    """Recognize only complete fields with decimal caches, within one header/footer paragraph."""
    if root.tag not in _STORY_ROOTS:
        return set()
    allowed = set()
    for paragraph in root.iter(f"{{{W}}}p"):
        runs = [_run_content(run) for run in paragraph]
        for begin, code, divider, cache, end in zip(runs, runs[1:], runs[2:], runs[3:], runs[4:], strict=False):
            if any(element is None for element in (begin, code, divider, cache, end)):
                continue
            if (
                _marker(begin, "begin")
                and _text_node(code, _FIELD_CODE, _PAGINATION_CODE)
                and _marker(divider, "separate")
                and _text_node(cache, f"{{{W}}}t", _DECIMAL_CACHE)
                and _marker(end, "end")
            ):
                allowed.update((begin, code, divider, end))
    return allowed
