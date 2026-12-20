"""Macro-free workbook review, formula dependency checks and surgical OOXML replacement."""

from __future__ import annotations

import io
import json
import re
import zipfile
from collections import defaultdict
from decimal import Decimal, InvalidOperation
from typing import Any, Literal, NoReturn
from urllib.parse import unquote

from openpyxl import load_workbook
from openpyxl.formula.tokenizer import Tokenizer
from openpyxl.utils.cell import coordinate_to_tuple, range_boundaries

from src.masking.mapping import MarkerCollisionError, compile_placeholders, marker_tokens
from src.masking.ooxml.package import _secure_parse, etree
from src.masking.review_types import selected_types
from src.masking.rule_based import get_masker
from src.masking.xlsm_input import (
    MAX_PROPOSAL_TEXT,
    MAX_REVIEW_CELLS,
    classify_excel_package,
    normalize_xlsm_to_xlsx,
    validate_simple_xlsx,
)
from src.masking.xlsx_manual_money import ManualMoneySelection, manual_money_candidate, validate_manual_selection
from src.masking.xlsx_money import _hidden
from src.masking.xlsx_money_formulas import formula_references
from src.masking.xlsx_money_package import refresh_formulas, replace_cell
from src.masking.xlsx_service import mask_plan, review_xlsx_in_memory
from src.office.errors import OfficeContentError
from src.office.package import sanitize_envelope
from src.office.storage import digest
from src.office.version import engine_version

_S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_CONVERTER = "xlsx-raw-v1"
_OTHER_NUMBER_LENGTH = {"полис омс": 16, "банковский счёт": 20, "банковский счет": 20}
_ASCII_NUMBER = re.compile(r"[0-9]+")
_ADDRESS = re.compile(r"[A-Z]{1,3}[1-9][0-9]{0,6}")
_MAX_WORKBOOK_BYTES = 25 * 1024**2
_MAX_GRID = 250_000
_MAX_REFS = 25_000
_MAX_TEXT = 2_000_000
_MAX_XML_NODES = 400_000
_FORBIDDEN = {
    "extLst",
    "oleObjects",
    "controls",
    "externalReferences",
    "drawing",
    "legacyDrawing",
    "legacyDrawingHF",
    "webPublishItems",
    "smartTags",
    "hyperlinks",
    "calculatedColumnFormula",
    "totalsRowFormula",
    "AlternateContent",
    "rPh",
    "phoneticPr",
    "customSheetViews",
    "webPublishing",
    "headerFooter",
    "picture",
}
_EMPTY_CORE = b'<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>'
_EMPTY_APP = b'<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"/>'


def fail(code: str = "unsupported_workbook") -> NoReturn:
    raise OfficeContentError(code) from None


def inspect(source: bytes, *, expected_kind: str | None = None) -> dict:
    """Check the true format and isolate opaque VBA before any workbook library sees the file."""
    try:
        kind = classify_excel_package(source, _MAX_WORKBOOK_BYTES)
        if expected_kind is not None and kind != expected_kind:
            fail("format_mismatch")
        if kind == "xlsm":
            source = normalize_xlsm_to_xlsx(source, _MAX_WORKBOOK_BYTES)
        validate_simple_xlsx(source, _MAX_WORKBOOK_BYTES)
        return _inspect_normalized(source, kind)
    except OfficeContentError:
        raise
    except Exception:  # noqa: BLE001 - malformed package errors must never expose parser messages
        # ZIP, XML and workbook parsers can put user data in their exceptions.
        fail()


def _inspect_normalized(source: bytes, kind: str) -> dict:
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        roots = {}
        node_count = 0
        for name in archive.namelist():
            root = _secure_parse(archive.read(name))
            node_count += sum(1 for _ in root.iter())
            if node_count > _MAX_XML_NODES:
                fail("unreviewable_content")
            roots[name] = root
    for root in roots.values():
        if root.getprevious() is not None or root.getnext() is not None:
            fail()
        for element in root.iter():
            if not isinstance(element.tag, str) or element.tag.rsplit("}", 1)[-1] in _FORBIDDEN:
                fail()
            if element.tag == f"{{{_S}}}numFmt" and len(element.get("formatCode", "")) > 255:
                fail()

    workbook = roots["xl/workbook.xml"]
    if workbook.tag != f"{{{_S}}}workbook":
        fail()
    relationships = {
        element.get("Id"): element.get("Target", "")
        for element in roots["xl/_rels/workbook.xml.rels"]
        if element.get("Type") == f"{_R}/worksheet"
    }
    sheets: dict[str, str] = {}
    seen: set[str] = set()
    for item in workbook.findall(f"{{{_S}}}sheets/{{{_S}}}sheet"):
        target = relationships[item.get(f"{{{_R}}}id")]
        part = target.lstrip("/") if target.startswith("/") else "xl/" + target
        name = item.get("name", "")
        if (
            not name
            or len(name) > 31
            or name.casefold() in seen
            or part in sheets.values()
            or roots[part].tag != f"{{{_S}}}worksheet"
        ):
            fail()
        seen.add(name.casefold())
        sheets[name] = part
    worksheet_parts = {part for part in roots if re.fullmatch(r"xl/worksheets/sheet[0-9]+\.xml", part)}
    if not sheets or set(sheets.values()) != worksheet_parts or len(sheets) > 256:
        fail()
    names: dict[str, str] = {}
    name_ids: set[str] = set()
    for node in workbook.findall(f"{{{_S}}}definedNames/{{{_S}}}definedName"):
        name = node.get("name", "")
        if (
            not name
            or node.get("localSheetId") is not None
            or name.casefold() in name_ids
            or _ADDRESS.fullmatch(name.upper()) is not None
            or len(names) >= 1024
            or not node.text
            or node.get("function") in {"1", "true"}
            or node.get("vbProcedure") in {"1", "true"}
        ):
            fail("unsupported_formula")
        name_ids.add(name.casefold())
        names[name] = node.text

    formulas: dict[tuple[str, str], str] = {}
    grid_size = cell_count = total_text = 0
    cells: dict[tuple[str, str], Any] = {}
    strings = roots.get("xl/sharedStrings.xml")
    shared = list(strings) if strings is not None else []
    if len(shared) > MAX_REVIEW_CELLS or any(item.tag != f"{{{_S}}}si" for item in shared):
        fail()
    for sheet, part in sheets.items():
        max_row = max_col = 0
        root = roots[part]
        sheet_cells = root.findall(f"{{{_S}}}sheetData/{{{_S}}}row/{{{_S}}}c")
        if len(sheet_cells) != len(root.findall(f".//{{{_S}}}c")):
            fail()
        cell_count += len(sheet_cells)
        if cell_count > MAX_REVIEW_CELLS:
            fail("unreviewable_content")
        for cell in sheet_cells:
            address = cell.get("r", "")
            if not _ADDRESS.fullmatch(address) or (sheet, address) in cells:
                fail()
            row, col = coordinate_to_tuple(address)
            if row > 1048576 or col > 16384 or int(cell.getparent().get("r", row)) != row:
                fail()
            max_row, max_col = max(row, max_row), max(col, max_col)
            cells[sheet, address] = cell
            if len(cell) != len({child.tag for child in cell}) or any(
                child.tag not in {f"{{{_S}}}v", f"{{{_S}}}is", f"{{{_S}}}f"} for child in cell
            ):
                fail()
            formula = cell.find(f"{{{_S}}}f")
            content = cell.findtext(f"{{{_S}}}v") or ""
            data_type = cell.get("t", "n")
            if data_type not in {"n", "s", "str", "inlineStr", "d", "b", "e"}:
                fail()
            inline = cell.find(f"{{{_S}}}is")
            if inline is not None and (
                data_type != "inlineStr" or formula is not None or cell.find(f"{{{_S}}}v") is not None
            ):
                fail()
            if data_type == "inlineStr" and (formula is not None or content):
                fail()
            if data_type == "s":
                if not content.isascii() or not content.isdigit() or len(content) > 8 or int(content) >= len(shared):
                    fail()
                total_text += sum(len(text) for text in shared[int(content)].itertext())
            elif (
                data_type == "n"
                and content
                and (
                    len(content) > 128
                    or not re.fullmatch(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d{1,3})?", content)
                    or abs(Decimal(content).adjusted()) > 308
                )
            ):
                fail()
            total_text += sum(len(text) for text in cell.itertext())
            if total_text > _MAX_TEXT:
                fail("unreviewable_content")
            if formula is not None:
                if formula.get("t", "normal") != "normal" or not formula.text or formula.get("ref") is not None:
                    fail("unsupported_formula")
                formulas[(sheet, address)] = "=" + formula.text
        merged: set[tuple[int, int]] = set()
        for merge in root.iter(f"{{{_S}}}mergeCell"):
            left, top, right, bottom = range_boundaries(merge.get("ref", ""))
            if (
                left is None
                or top is None
                or right is None
                or bottom is None
                or not 1 <= left <= right <= 16384
                or not 1 <= top <= bottom <= 1048576
            ):
                fail()
            if len(merged) + (right - left + 1) * (bottom - top + 1) > MAX_REVIEW_CELLS:
                fail("unreviewable_content")
            for r in range(top, bottom + 1):
                for c in range(left, right + 1):
                    if (r, c) in merged:
                        fail()
                    merged.add((r, c))
            max_row, max_col = max(bottom, max_row), max(right, max_col)
        grid_size += max_row * max_col
        if grid_size > _MAX_GRID:
            fail("unreviewable_content")

    references: list[tuple[str, tuple[int, int, int, int]]] = []

    def collect(formula: str, sheet: str, origin: Literal["cell", "definition", "rule"] = "cell") -> None:
        try:
            references.extend(formula_references(formula, sheet, names, set(sheets), origin=origin))
        except ValueError, TypeError, KeyError:
            fail("unsupported_formula")
        if len(references) > _MAX_REFS:
            fail("unsupported_formula")

    for (sheet, _cell), formula in formulas.items():
        collect(formula, sheet)
    for formula in names.values():
        collect("=" + formula.lstrip("="), next(iter(sheets)), "definition")
    for sheet, part in sheets.items():
        for element in roots[part].iter():
            if element.tag.rsplit("}", 1)[-1] in {"formula", "formula1", "formula2"} and element.text:
                collect("=" + element.text.lstrip("="), sheet, "rule")
    return {
        "source": source,
        "kind": kind,
        "roots": roots,
        "sheets": sheets,
        "cells": cells,
        "formulas": formulas,
        "references": references,
    }


def _formula_targets(package: dict) -> set[tuple[str, str]]:
    """Mark existing referenced cells without materializing worksheet-sized ranges."""
    events: dict[str, list[tuple[int, int, int, int]]] = defaultdict(list)
    for sheet, (left, top, right, bottom) in package["references"]:
        events[sheet].extend(((top, left, right, 1), (bottom + 1, left, right, -1)))
    targets = set(package["formulas"])
    cells = sorted((sheet, *coordinate_to_tuple(address), address) for sheet, address in package["cells"])
    previous = None
    tree: list[int] = []
    for sheet, row, col, address in cells:
        if not events.get(sheet):
            continue
        if previous != sheet:
            previous = sheet
            events[sheet].sort(reverse=True)
            tree = [0] * 16385
        while events[sheet] and events[sheet][-1][0] <= row:
            _, left, right, delta = events[sheet].pop()
            for boundary, change in ((left, delta), (right + 1, -delta)):
                index = boundary
                while index < len(tree):
                    tree[index] += change
                    index += index & -index
        count = 0
        index = col
        while index:
            count += tree[index]
            index -= index & -index
        if count:
            targets.add((sheet, address))
    return targets


def _metadata(roots: dict) -> list[dict[str, str]]:
    core = roots.get("docProps/core.xml")
    if core is None:
        return []
    return [
        {"text": node.text}
        for node in core
        if node.text
        and node.text.strip()
        and node.tag.rsplit("}", 1)[-1]
        in {"creator", "lastModifiedBy", "title", "subject", "description", "keywords", "category"}
    ]


def _review(package: dict, labels: list[str], manual: list[dict] | None = None) -> dict[str, Any]:
    source = package["source"]
    chosen = selected_types("xlsx", labels)
    targets = _formula_targets(package)
    workbook = load_workbook(io.BytesIO(source), data_only=False, keep_links=False)
    if list(package["sheets"]) != workbook.sheetnames:
        fail()
    result = review_xlsx_in_memory(source, workbook, get_masker(), chosen)
    money = result.get("money_review")
    if manual and "amount" in chosen and money:
        known = {(item["sheet"], item["cell"], item["start"], item["end"]) for item in money["candidates"]}
        for item in manual:
            candidate = manual_money_candidate(source, workbook, ManualMoneySelection.model_validate(item))
            location = candidate["sheet"], candidate["cell"], candidate["start"], candidate["end"]
            if location not in known:
                money["candidates"].append(candidate)
                known.add(location)
    proposals = result["proposals"]
    if money:
        proposals.extend(
            {**item, "label": "amount", "value": str(item["source_value"])} for item in money["candidates"]
        )
    if len(proposals) > MAX_REVIEW_CELLS or sum(len(p["value"]) for p in proposals) > MAX_PROPOSAL_TEXT:
        fail("unreviewable_content")
    blocks: list[dict[str, Any]] = []
    by_cell: dict[tuple[str, str], dict[str, Any]] = {}
    shared = package["roots"].get("xl/sharedStrings.xml")
    displayed = {(p["sheet"], p["cell"]): p["value"] for p in proposals}
    for (sheet, address), cell in package["cells"].items():
        row, column = coordinate_to_tuple(address)
        data_type = cell.get("t", "n")
        value = cell.findtext(f"{{{_S}}}v") or ""
        if data_type == "s":
            value = "".join(node.text or "" for node in shared[int(value)].iter(f"{{{_S}}}t"))
        elif data_type == "inlineStr":
            value = "".join(node.text or "" for node in cell.iter(f"{{{_S}}}t"))
        key = sheet, address
        if key in package["formulas"]:
            value = package["formulas"][key]
        if not value:
            continue
        workbook_cell = workbook[sheet][address]
        if workbook_cell.value is None or (
            data_type in {"s", "inlineStr", "str"} and str(workbook_cell.value) != value
        ):
            fail("unreviewable_content")
        # A padded identifier under a typed header is reviewed using its displayed digits.
        if data_type == "n" and key in displayed and str(displayed[key]) != value:
            if Decimal(displayed[key]) != Decimal(value):
                fail("unreviewable_content")
            value = displayed[key]
        block = {
            "part": f"{sheet}!{address}",
            "sheet": sheet,
            "cell": address,
            "category": "cell",
            "container_index": row * 16384 + column,
            "paragraph_index": None,
            "text": value,
            "hidden": _hidden(workbook[sheet], workbook_cell),
            "numeric": data_type == "n" and key not in package["formulas"],
            "formula_target": key in targets,
            "formula": key in package["formulas"],
        }
        blocks.append(block)
        by_cell[key] = block
    workbook.close()
    for item in proposals:
        origin = by_cell.get((item["sheet"], item["cell"]))
        if not origin or origin["text"] != item["value"] or origin["text"][item["start"] : item["end"]] != item["text"]:
            fail("unreviewable_content")
        item.update(
            {
                "part": origin["part"],
                "category": "cell",
                "container_index": origin["container_index"],
                "paragraph_index": None,
                "container_text": origin["text"],
                "node_ranges": [],
                "mask_ranges": [],
                "formula_target": origin["formula_target"],
                "hidden": origin["hidden"],
            }
        )
        if origin["formula_target"]:
            item["rejection_reason"] = "formula_target"
    blocks.extend(
        {
            "part": "docProps/core.xml",
            "category": "core_properties",
            "container_index": 1000000000 + index,
            "paragraph_index": None,
            "text": item["text"],
        }
        for index, item in enumerate(_metadata(package["roots"]))
    )
    return {
        "proposals": proposals,
        "blocks": blocks,
        "sheets": result["sheets"],
        "analysis": result["analysis"],
        "engine": engine_version(),
        "converter": _CONVERTER,
        "money_observations": money["observations"] if money else [],
    }


def review(source: bytes, labels: list[str], manual: list[dict] | None = None) -> dict[str, Any]:
    """Accept only the normalized file whose hash will be bound to confirmation."""
    try:
        return _review(inspect(source, expected_kind="xlsx"), labels, manual)
    except OfficeContentError:
        raise
    except Exception:  # noqa: BLE001 - malformed package errors must never expose parser messages
        fail()


_NUMBER = re.compile(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d{1,3})?")


def _other_number_cells(blocks: dict[str, dict], sheets: dict[str, str]) -> dict[tuple[str, str], str]:
    lengths: dict[tuple[str, int], int] = {}
    preserved: dict[tuple[str, str], str] = {}
    for locator, block in blocks.items():
        sheet, address = locator.rsplit("!", 1)
        row, column = coordinate_to_tuple(address)
        text = block["text"]
        if row == 1:
            length = _OTHER_NUMBER_LENGTH.get(text.strip().casefold())
            if length is not None:
                lengths[sheet, column] = length
        elif len(text) == lengths.get((sheet, column)) and _ASCII_NUMBER.fullmatch(text):
            preserved[sheets[sheet], address] = text
    return preserved


def _plain_inline_text(element: etree._Element) -> etree._Element | None:
    if len(element) != 1 or element[0].tag != f"{{{_S}}}t":
        return None
    text = element[0]
    if len(text) or text.tail or element.text:
        return None
    return text


def _verified_other_numbers(
    roots: dict[str, etree._Element],
    preserved: dict[tuple[str, str], str],
    masks: dict[tuple[str, str], str],
) -> set[etree._Element]:
    shared = roots.get("xl/sharedStrings.xml")
    allowed: set[etree._Element] = set()
    shared_references: dict[int, bool] = {}
    verified_masks: set[tuple[str, str]] = set()
    for part, root in roots.items():
        if root.tag != f"{{{_S}}}worksheet":
            continue
        for cell in root.iter(f"{{{_S}}}c"):
            key = (part, cell.get("r", ""))
            expected = preserved.get(key)
            kind = cell.get("t")
            if kind == "inlineStr" and len(cell) == 1 and cell[0].tag == f"{{{_S}}}is":
                text = _plain_inline_text(cell[0])
                if key in masks and "".join(node.text or "" for node in cell[0].iter(f"{{{_S}}}t")) == masks[key]:
                    verified_masks.add(key)
                if text is not None and expected is not None and text.text == expected:
                    allowed.update((cell[0], text))
            elif kind == "str" and expected is not None and len(cell) == 1:
                value = cell[0]
                if value.tag == f"{{{_S}}}v" and len(value) == 0 and value.text == expected:
                    allowed.add(value)
            elif kind == "s" and shared is not None:
                index = cell.findtext(f"{{{_S}}}v", "")
                if not re.fullmatch(r"[0-9]{1,8}", index) or (position := int(index)) >= len(shared):
                    fail()
                item = shared[position]
                text = _plain_inline_text(item) if item.tag == f"{{{_S}}}si" else None
                confirmed = len(cell) == 1 and expected is not None and text is not None and text.text == expected
                shared_references[position] = shared_references.get(position, True) and confirmed
    if verified_masks != masks.keys():
        fail("accepted_value_remains")
    if shared is not None:
        for position, confirmed in shared_references.items():
            if confirmed:
                allowed.update((shared[position], shared[position][0]))
    return allowed


def _short_identifier(item: dict) -> bool:
    text = str(item["text"])
    return bool(_ASCII_NUMBER.fullmatch(text)) and (
        (item.get("label") == "snils" and len(text) == 11)
        or (item.get("detail_kind") == "ИНН" and item.get("label") == "bank_details" and len(text) in (10, 12))
    )


def verify_result(
    source: bytes,
    accepted: list[dict],
    preserved: dict[tuple[str, str], str],
    masks: dict[tuple[str, str], str],
) -> None:
    # Short numeric amounts often equal structural IDs or dimensions in OOXML.
    # Check them in actual data and formula contexts, not in formatting metadata.
    amounts = {
        str(item["text"]) for item in accepted if item.get("label") == "amount" and _NUMBER.fullmatch(str(item["text"]))
    }
    values = {str(item["text"]) for item in accepted} - amounts
    strict_values = {str(item["text"]) for item in accepted if not _short_identifier(item)} - amounts
    pattern = compile_placeholders(dict.fromkeys(values, ""))
    strict = pattern if strict_values == values else compile_placeholders(dict.fromkeys(strict_values, ""))
    numeric = {Decimal(value) for value in amounts}
    markers = (
        compile_placeholders({match: "" for mask in masks.values() for match in marker_tokens(mask)})
        if amounts
        else None
    )

    roots = {}
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        for name in archive.namelist():
            if name in roots or not name.endswith((".xml", ".rels")):
                fail()
            roots[name] = _secure_parse(archive.read(name))
    allowed = _verified_other_numbers(roots, preserved, masks)
    for root in roots.values():
        for element in root.iter():
            text = element.text or ""
            if element.tag.rsplit("}", 1)[-1] in {"si", "is", "text"}:
                text = "".join(element.itertext())
            if amounts:
                local = element.tag.rsplit("}", 1)[-1]
                if (
                    local == "v"
                    and element.getparent().get("t") != "s"
                    and _NUMBER.fullmatch(text)
                    and Decimal(text) in numeric
                ):
                    fail("accepted_value_remains")
                if local in {"t", "si", "is"}:
                    plain = markers.sub("", text) if markers else text
                    if any(Decimal(match.group()) in numeric for match in _NUMBER.finditer(plain)):
                        fail("accepted_value_remains")
                if local in {"f", "formula", "formula1", "formula2", "definedName"}:
                    for token in Tokenizer("=" + text.lstrip("=")).items:
                        if token.subtype in {"NUMBER", "TEXT"} and any(
                            Decimal(match.group()) in numeric for match in _NUMBER.finditer(token.value)
                        ):
                            fail("accepted_value_remains")
            in_text = strict if element in allowed else pattern
            if (
                (in_text and in_text.search(text))
                or (pattern and element.tail and pattern.search(element.tail))
                or (pattern and any(pattern.search(unquote(attr)) for attr in element.attrib.values()))
            ):
                fail("accepted_value_remains")


def _confirm(
    source: bytes, decisions: list[dict], labels: list[str], *, allow_no_matches: bool, manual: list[dict] | None = None
) -> tuple[bytes, str, dict]:
    package = inspect(source, expected_kind="xlsx")
    current = _review(package, labels, manual)
    proposals = {item["id"]: item for item in current["proposals"]}
    if len(decisions) > 2 * MAX_REVIEW_CELLS or any(
        not isinstance(item, dict) or not isinstance(item.get("id"), str) for item in decisions
    ):
        fail("pending_decisions")
    choices = {item.get("id"): item for item in decisions}
    if (
        len(choices) != len(decisions)
        or not set(proposals).issubset(choices)
        or any(type(item.get("accepted")) is not bool for item in choices.values())
    ):
        fail("pending_decisions")
    if not proposals and allow_no_matches is not True:
        fail("no_matches_confirmation_required")
    accepted = [item for key, item in proposals.items() if choices[key]["accepted"]]
    blocks = {block["part"]: block for block in current["blocks"] if block["category"] == "cell"}
    for key in choices.keys() - proposals.keys():
        decision = choices[key]
        if (
            not isinstance(key, str)
            or not re.fullmatch(r"manual-[a-f0-9-]{36}", key)
            or decision.get("review_kind") != "manual"
            or decision.get("label") not in labels
        ):
            fail("pending_decisions")
        block = blocks.get(decision.get("part")) if isinstance(decision.get("part"), str) else None
        if block is None:
            fail("unreviewable_content")
        start, end = decision.get("start"), decision.get("end")
        if (
            type(start) is not int
            or type(end) is not int
            or not 0 <= start < end <= len(block["text"])
            or block["text"][start:end] != decision.get("text")
        ):
            fail("pending_decisions")
        sheet, coordinate = block["part"].rsplit("!", 1)
        try:
            validate_manual_selection(
                block["text"], start, end, numeric=block["numeric"], amount=decision["label"] == "amount"
            )
        except ValueError, InvalidOperation:
            fail("pending_decisions")
        row, column = coordinate_to_tuple(coordinate)
        if decision["accepted"]:
            accepted.append(
                {
                    "id": key,
                    "part": block["part"],
                    "sheet": sheet,
                    "cell": coordinate,
                    "row": row,
                    "column": column,
                    "label": decision["label"],
                    "value": block["text"],
                    "text": block["text"][start:end],
                    "start": start,
                    "end": end,
                    "assigned": True,
                }
            )
    for item in accepted:
        sheet, coordinate = item["sheet"], item["cell"]
        if blocks[item["part"]]["formula_target"]:
            error = OfficeContentError("formula_target")
            error.locations = [{"sheet_index": list(package["sheets"]).index(sheet) + 1, "cell": coordinate}]
            raise error
    try:
        plan = mask_plan(current["blocks"], accepted)
    except ValueError:
        fail("overlapping_masks")
    roots, replacements = package["roots"], {}
    # Caches can contain stale or unrelated original values. Excel recalculates
    # supported formulas on opening the workbook. Preserve the formula itself.
    for sheet, address in package["formulas"]:
        cell = package["cells"][sheet, address]
        for cached in cell.findall(f"{{{_S}}}v"):
            cell.remove(cached)
            part = package["sheets"][sheet]
            replacements[part] = roots[part]
        if cell.get("t") in {"str", "b", "e", "s"}:
            cell.attrib.pop("t")
            part = package["sheets"][sheet]
            replacements[part] = roots[part]
    if package["formulas"]:
        refresh_formulas(roots["xl/workbook.xml"])
        replacements["xl/workbook.xml"] = roots["xl/workbook.xml"]
    for (sheet, coordinate), value in plan.cells.items():
        part = package["sheets"][sheet]
        root = roots[part]
        cell = package["cells"][sheet, coordinate]
        replace_cell(cell, value, plan.spans[sheet, coordinate], roots.get("xl/sharedStrings.xml"))
        replacements[part] = root
    # Remove unreferenced shared strings and reindex retained references. An
    # accepted value retained by another independent cell makes export fail.
    strings = roots.get("xl/sharedStrings.xml")
    if strings is not None:
        cells = [cell for part in package["sheets"].values() for cell in roots[part].findall(f".//{{{_S}}}c[@t='s']")]
        used = sorted({int(cell.find(f"{{{_S}}}v").text) for cell in cells})
        original = list(strings)
        mapping = {old: new for new, old in enumerate(used)}
        for child in list(strings):
            strings.remove(child)
        for old in used:
            strings.append(original[old])
        strings.set("count", str(len(cells)))
        strings.set("uniqueCount", str(len(used)))
        for cell in cells:
            value = cell.find(f"{{{_S}}}v")
            value.text = str(mapping[int(value.text)])
        replacements |= {part: roots[part] for part in package["sheets"].values()}
        replacements["xl/sharedStrings.xml"] = strings
    output = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source)) as archive, zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as target:
        for name in archive.namelist():
            if name in {"docProps/core.xml", "docProps/app.xml"}:
                target.writestr(name, _EMPTY_CORE if name == "docProps/core.xml" else _EMPTY_APP)
                continue
            target.writestr(
                name,
                etree.tostring(replacements[name], encoding="UTF-8", xml_declaration=True)
                if name in replacements
                else archive.read(name),
            )
    result = output.getvalue()
    if len(result) > _MAX_WORKBOOK_BYTES:
        fail("unreviewable_content")
    masks = {(package["sheets"][sheet], coordinate): value for (sheet, coordinate), value in plan.cells.items()}
    preserved = _other_number_cells(blocks, package["sheets"])
    verify_result(result, [*accepted, *_metadata(roots)], preserved, masks)
    result = sanitize_envelope(
        result, [item for item in [*accepted, *_metadata(roots)] if item.get("label") != "amount"]
    )
    if len(result) > _MAX_WORKBOOK_BYTES:
        fail("unreviewable_content")
    binding = {
        "source_sha256": digest(source),
        "decisions_sha256": digest(
            json.dumps(decisions, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
        ),
        "result_sha256": digest(result),
        "engine": engine_version(),
        "converter": _CONVERTER,
    }
    return result, plan.keys.to_yaml(), binding


def confirm(
    source: bytes, decisions: list[dict], labels: list[str], *, allow_no_matches: bool, manual: list[dict] | None = None
) -> tuple[bytes, str, dict]:
    try:
        return _confirm(source, decisions, labels, allow_no_matches=allow_no_matches, manual=manual)
    except OfficeContentError:
        raise
    except MarkerCollisionError:
        fail("marker_collision")
    except Exception:  # noqa: BLE001 - malformed package errors must never expose parser messages
        fail()
