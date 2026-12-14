"""Conservative, macro-free import and surgical, formula-protected XLSX masking."""

from __future__ import annotations

import io
import json
import re
import zipfile
from typing import Any, NoReturn, cast
from urllib.parse import unquote

from openpyxl import load_workbook
from openpyxl.formula.tokenizer import Tokenizer
from openpyxl.utils import FORMULAE
from openpyxl.utils.cell import coordinate_to_tuple, range_boundaries

from src.masking.core_metadata import mask_core_metadata
from src.masking.ooxml.package import _secure_parse, etree
from src.masking.review_ranges import validate_source_range
from src.masking.review_types import selected_types
from src.masking.rule_based import get_masker
from src.masking.variant_keys import bind_variant
from src.masking.xlsm_input import classify_excel_package, normalize_xlsm_to_xlsx, validate_simple_xlsx
from src.masking.xlsx_service import _mask_plan, review_xlsx_in_memory
from src.office.docx import OfficeContentError, core_values
from src.office.package import sanitize_envelope
from src.office.storage import digest
from src.office.version import engine_version

_S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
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
_CONVERTER = "xlsx-raw-v1"
_OTHER_NUMBER_LENGTH = {"полис омс": 16, "банковский счёт": 20, "банковский счет": 20}
_ASCII_NUMBER = re.compile(r"[0-9]+")


def fail(code: str = "unsupported_workbook") -> NoReturn:
    raise OfficeContentError(code)


def inspect(source: bytes) -> dict:
    # Apply the same part and relationship allowlist before opening either kind.
    kind = classify_excel_package(source, 25 * 1024**2)
    if kind == "xlsm":
        source = normalize_xlsm_to_xlsx(source, 25 * 1024**2)
    else:
        validate_simple_xlsx(source, 25 * 1024**2)
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        roots = {
            name: _secure_parse(archive.read(name)) for name in archive.namelist() if name.endswith((".xml", ".rels"))
        }
    for root in roots.values():
        for element in root.iter():
            local = element.tag.rsplit("}", 1)[-1] if isinstance(element.tag, str) else ""
            if local in {
                "extLst",
                "oleObjects",
                "controls",
                "externalReferences",
                "drawing",
                "legacyDrawing",
                "legacyDrawingHF",
                "webPublishItems",
                "smartTags",
            }:
                fail()
    workbook = roots["xl/workbook.xml"]
    relationships = {element.get("Id"): element.get("Target", "") for element in roots["xl/_rels/workbook.xml.rels"]}
    sheets = {}
    for item in workbook.findall(f"{{{_S}}}sheets/{{{_S}}}sheet"):
        target = relationships[item.get(f"{{{_R}}}id")]
        part = target.lstrip("/") if target.startswith("/") else "xl/" + target
        sheets[item.get("name")] = part
    names = {
        node.get("name"): node.text or "" for node in workbook.findall(f"{{{_S}}}definedNames/{{{_S}}}definedName")
    }
    if any(
        node.get("localSheetId") is not None for node in workbook.findall(f"{{{_S}}}definedNames/{{{_S}}}definedName")
    ):
        fail("unsupported_formula")
    formulas = {}
    for sheet, part in sheets.items():
        for cell in roots[part].findall(f".//{{{_S}}}c"):
            formula = cell.find(f"{{{_S}}}f")
            if formula is not None:
                if formula.get("t", "normal") != "normal" or not formula.text:
                    fail("unsupported_formula")
                formulas[(sheet, cell.get("r"))] = "=" + formula.text
    references = []
    for (sheet, _cell), formula in formulas.items():
        references.extend(formula_references(formula, sheet, names, set(sheets)))
    # Validate unused names too: opening a macro-free result must not carry a
    # hidden external formula/function in a defined name.
    for formula in names.values():
        references.extend(formula_references("=" + formula.lstrip("="), next(iter(sheets)), names, set(sheets)))
    for sheet, part in sheets.items():
        for element in roots[part].iter():
            if element.tag.rsplit("}", 1)[-1] in {"formula", "formula1", "formula2"} and element.text:
                # Literal validation lists are strings, never cell references.
                references.extend(formula_references("=" + element.text.lstrip("="), sheet, names, set(sheets)))
    return {
        "source": source,
        "kind": kind,
        "roots": roots,
        "sheets": sheets,
        "formulas": formulas,
        "references": references,
    }


def formula_references(
    formula: str, current_sheet: str, names: dict, sheets: set, trail: frozenset[str] = frozenset()
) -> list[tuple[str, tuple]]:
    references = []
    try:
        tokens = Tokenizer(formula).items
        for token in tokens:
            if token.type == "FUNC" and token.subtype == "OPEN":
                function = token.value[:-1].upper()
                if function not in FORMULAE or function in _DANGEROUS:
                    fail("unsupported_formula")
            if token.type != "OPERAND" or token.subtype != "RANGE":
                continue
            value = token.value
            if value in names:
                if value in trail:
                    fail("unsupported_formula")
                references.extend(
                    formula_references("=" + names[value].lstrip("="), current_sheet, names, sheets, trail | {value})
                )
                continue
            if any(char in value for char in "[]"):
                fail("unsupported_formula")
            sheet, address = current_sheet, value
            if "!" in value:
                sheet, address = value.rsplit("!", 1)
                if sheet.startswith("'") and sheet.endswith("'"):
                    sheet = sheet[1:-1].replace("''", "'")
            if sheet not in sheets or ":" in sheet:
                fail("unsupported_formula")
            bounds = range_boundaries(address)
            if any(value is None for value in bounds):
                fail("unsupported_formula")
            if not (1 <= bounds[0] <= bounds[2] <= 16384 and 1 <= bounds[1] <= bounds[3] <= 1048576):
                fail("unsupported_formula")
            references.append((sheet, bounds))
    except ValueError, KeyError, TypeError:
        fail("unsupported_formula")
    return references


def review(source: bytes, labels: list[str]) -> dict[str, Any]:
    package = inspect(source)
    if package["source"] != source:
        fail("unnormalized_workbook")
    chosen = selected_types("xlsx", labels)
    result = cast(
        "dict[str, Any]",
        review_xlsx_in_memory(source, get_masker(), selected_types=chosen, include_amounts="amount" in chosen),
    )
    proposals, blocks = [], []
    for item in result["proposals"]:
        proposals.append(
            {
                **item,
                "part": f"{item['sheet']}!{item['cell']}",
                "category": "cell",
                "container_index": item["row"] * 16384 + item["column"],
                "paragraph_index": None,
                "container_text": item["value"],
                "node_ranges": [],
                "mask_ranges": [],
            }
        )
    money = result.get("money_review")
    if money:
        for item in money["candidates"]:
            proposals.append(
                {
                    **item,
                    "label": "amount",
                    "part": f"{item['sheet']}!{item['cell']}",
                    "category": "cell",
                    "container_index": item["row"] * 16384 + item["column"],
                    "paragraph_index": None,
                    "container_text": str(item["source_value"]),
                    "value": str(item["source_value"]),
                    "text": item["text"],
                    "node_ranges": [],
                    "mask_ranges": [],
                }
            )
    strings = package["roots"].get("xl/sharedStrings.xml")
    shared = list(strings) if strings is not None else []
    for sheet, part in package["sheets"].items():
        for cell in package["roots"][part].findall(f".//{{{_S}}}c"):
            address = cell.get("r", "")
            row, column = coordinate_to_tuple(address)
            value_node = cell.find(f"{{{_S}}}v")
            value = value_node.text or "" if value_node is not None else ""
            if cell.get("t") == "s":
                value = "".join(node.text or "" for node in shared[int(value)].iter(f"{{{_S}}}t"))
            elif cell.get("t") == "inlineStr":
                value = "".join(node.text or "" for node in cell.iter(f"{{{_S}}}t"))
            formula = cell.find(f"{{{_S}}}f")
            if formula is not None:
                value = "=" + (formula.text or "")
            if value:
                blocks.append(
                    {
                        "part": f"{sheet}!{address}",
                        "category": "cell",
                        "container_index": row * 16384 + column,
                        "paragraph_index": None,
                        "text": value,
                    }
                )
    if len(blocks) > 10000:
        fail("unreviewable_content")
    blocks.extend(
        {
            "part": "docProps/core.xml",
            "category": "core_properties",
            "container_index": 1000000000 + index,
            "paragraph_index": None,
            "text": item["text"],
        }
        for index, item in enumerate(core_values(source))
    )
    return {
        "proposals": proposals,
        "blocks": blocks,
        "sheets": result["sheets"],
        "analysis": result["analysis"],
        "engine": engine_version(),
        "converter": _CONVERTER,
    }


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
                if text is not None and key in masks and text.text == masks[key]:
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
    values = {str(item["text"]) for item in accepted}
    strict_values = {str(item["text"]) for item in accepted if not _short_identifier(item)}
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
            if (
                any(value in text for value in (strict_values if element in allowed else values))
                or (element.tail and any(value in element.tail for value in values))
                or any(value in attr for attr in map(unquote, element.attrib.values()) for value in values)
            ):
                fail("accepted_value_remains")


def confirm(
    source: bytes, decisions: list[dict], labels: list[str], *, allow_no_matches: bool
) -> tuple[bytes, str, dict]:
    current, package = review(source, labels), inspect(source)
    proposals = {item["id"]: item for item in current["proposals"]}
    choices = {item.get("id"): item for item in decisions}
    if (
        len(choices) != len(decisions)
        or not set(proposals).issubset(choices)
        or any(type(item.get("accepted")) is not bool for item in choices.values())
    ):
        fail("pending_decisions")
    if not proposals and not allow_no_matches:
        fail("no_matches_confirmation_required")
    accepted = [item for key, item in proposals.items() if choices[key]["accepted"]]
    blocks = {block["part"]: block for block in current["blocks"] if block["category"] == "cell"}
    for key in set(choices) - set(proposals):
        decision = choices[key]
        if (
            not isinstance(key, str)
            or not re.fullmatch(r"manual-[a-f0-9-]{36}", key)
            or decision.get("review_kind") != "manual"
            or decision.get("label") not in labels
        ):
            fail("pending_decisions")
        block = blocks.get(decision.get("part"))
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
            validate_source_range(block["text"], start, end)
        except ValueError:
            fail("pending_decisions")
        row, column = coordinate_to_tuple(coordinate)
        if decision["accepted"]:
            accepted.append(
                {
                    "id": key,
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
    spans: dict[tuple[str, str], list[tuple[int, int]]] = {}
    for item in accepted:
        key = (item["sheet"], item["cell"])
        if any(item["start"] < end and start < item["end"] for start, end in spans.get(key, [])):
            fail("pending_decisions")
        spans.setdefault(key, []).append((item["start"], item["end"]))
    for item in accepted:
        sheet, coordinate = item["sheet"], item["cell"]
        row, column = coordinate_to_tuple(coordinate)
        if (sheet, coordinate) in package["formulas"] or any(
            owner == sheet and bounds[0] <= column <= bounds[2] and bounds[1] <= row <= bounds[3]
            for owner, bounds in package["references"]
        ):
            error = OfficeContentError("formula_target")
            error.locations = [{"sheet_index": list(package["sheets"]).index(sheet) + 1, "cell": coordinate}]
            raise error
    workbook = load_workbook(io.BytesIO(source), data_only=False)
    plan = _mask_plan(workbook, accepted, allow_amounts=True)
    roots, replacements = package["roots"], {}
    for (sheet, coordinate), value in plan.cells.items():
        part = package["sheets"][sheet]
        root = roots[part]
        cell = root.find(f".//{{{_S}}}c[@r='{coordinate}']")
        if cell is None:
            fail()
        for child in list(cell):
            cell.remove(child)
        cell.set("t", "inlineStr")
        etree.SubElement(etree.SubElement(cell, f"{{{_S}}}is"), f"{{{_S}}}t").text = value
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
            target.writestr(
                name,
                etree.tostring(replacements[name], encoding="UTF-8", xml_declaration=True)
                if name in replacements
                else archive.read(name),
            )
    result, keys = mask_core_metadata(source, output.getvalue(), plan.keys, "xlsx")
    result, keys = bind_variant(result, keys, current["analysis"]["id"], selected_types("xlsx", labels))
    masks = {(package["sheets"][sheet], coordinate): value for (sheet, coordinate), value in plan.cells.items()}
    preserved = _other_number_cells(blocks, package["sheets"])
    verify_result(result, [*accepted, *core_values(source)], preserved, masks)
    result = sanitize_envelope(result, [*accepted, *core_values(source)])
    binding = {
        "source_sha256": digest(source),
        "decisions_sha256": digest(
            json.dumps(decisions, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
        ),
        "result_sha256": digest(result),
        "engine": engine_version(),
        "converter": _CONVERTER,
    }
    return result, keys.to_yaml(), binding
