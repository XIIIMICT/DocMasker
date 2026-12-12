"""Independent bounded RTF text inventory and one confined LibreOffice conversion."""

from __future__ import annotations

import io
import re
import unicodedata
import zipfile
from collections import Counter
from dataclasses import dataclass, field, replace
from difflib import SequenceMatcher
from pathlib import Path
from typing import NoReturn

from src.masking.ooxml.package import _secure_parse, etree
from src.masking.rtf_extensions import NEST, TextLayer
from src.masking.rtf_input import (
    RtfInputLimits,
    _word,
    prepare_document,
    scan_rtf_for_external_fields,
    validate_rtf_input,
)
from src.office.docx import OfficeContentError, normalize_docx, scan_docx_for_external_links, strict_inventory
from src.office.libreoffice import ConverterError
from src.office.libreoffice import convert as convert_with_kit
from src.office.rtf_tables import MERGE, Grid, docx_grid

CONVERTER = Path("/opt/libreoffice26.8/program/soffice.bin")
VERSION = "libreoffice-26_8_2_2"
_FIELDS = {
    "author": "creator",
    "operator": "lastModifiedBy",
    "title": "title",
    "subject": "subject",
    "keywords": "keywords",
    "comment": "description",
    "doccomm": "description",
    "category": "category",
}
_SKIP = {
    "fonttbl",
    "colortbl",
    "stylesheet",
    "listtable",
    "listoverridetable",
    "listtext",
    "pntext",
    "pn",
    "generator",
    "expandedcolortbl",
    "creatim",
    "revtim",
    "printim",
    "buptim",
    "rsidtbl",
    "latentstyles",
    "mmathpr",
    "ftnsep",
    "ftnsepc",
    "aftnsep",
    "aftnsepc",
}
_PARTS = {"header", "headerl", "headerr", "headerf", "footer", "footerl", "footerr", "footerf"}
_LITERAL = {
    "emdash": "—",
    "endash": "–",
    "emspace": "\u2003",
    "enspace": "\u2002",
    "qmspace": "\u2005",
    "bullet": "•",
    "lquote": "‘",
    "rquote": "’",
    "ldblquote": "“",
    "rdblquote": "”",
    "tab": "\t",
    "line": "\n",
    "par": "\n",
    "cell": "\t",
    "row": "\n",
    "page": "\n",
    "column": "\n",
}
_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_DC = "http://purl.org/dc/elements/1.1/"
_CP = "http://schemas.openxmlformats.org/package/2006/metadata/core-properties"


def fail(code: str = "unsupported_rtf") -> NoReturn:
    raise OfficeContentError(code)


@dataclass
class State:
    part: str = "body"
    uc: int = 1
    codec: str = "cp1252"
    ansi: str = "cp1252"
    info: bool = False
    font_table: bool = False
    font: int | None = None


@dataclass
class Inventory:
    parts: dict[str, str]
    metadata: dict[str, str]
    table_rows: list[int]
    list_paragraphs: int
    variants: dict[str, str]
    grid: tuple[TextLayer, ...] = ()
    separators: dict[str, int] = field(default_factory=dict)
    body_blocks: tuple[tuple[str, tuple[str, ...]], ...] = ()
    variant_paragraphs: dict[str, tuple[str, ...]] = field(default_factory=dict)


def inventory(data: bytes) -> Inventory:
    document = prepare_document(data, RtfInputLimits())
    data = document.data
    fonts: dict[int, int] = {}
    boundaries: list[int] = []
    repeated: list[int] | None = None
    stack: list[State] = []
    state = State()
    texts: dict[str, list[str]] = {"body": []}
    parts_count: Counter = Counter()
    index, fallback, cells, list_paragraphs = 0, 0, 0, 0
    rows = []
    list_active = False
    pending = bytearray()
    variant_parts: dict[str, str] = {}
    grid = Grid() if re.search(rb"\\(?:clm[gr]|clvm[gr]|nestcell|nesttableprops)", data) else None
    flags: list[str] = []
    pending_merge = ""
    inner_values: list[str] = []
    inner_prefix = ""
    in_nested = False
    inner_rows = 0
    nested_cells: list[str] = []
    baseline: list[int] = []
    separators: Counter[str] = Counter()
    body_blocks: list[tuple[str, tuple[str, ...]]] = []
    paragraph_text: list[str] = []
    cell_text: list[str] = []
    row_cells: list[str] = []
    row_active = False
    part_text: dict[str, list[str]] = {}
    part_paragraphs: dict[str, list[str]] = {}

    def finish_part(part: str) -> None:
        value = canonical("".join(part_text.pop(part, [])))
        if value:
            part_paragraphs.setdefault(part, []).append(value)

    def finish_paragraph() -> None:
        text = canonical("".join(paragraph_text))
        if text:
            body_blocks.append(("paragraph", (text,)))
        paragraph_text.clear()

    def emit(text: str, *, capture: bool = True) -> None:
        if state.part == "empty_metadata":
            if text.strip():
                fail()
            return
        if state.part not in {"skip", "info"}:
            texts.setdefault(state.part, []).append(text)
            if capture and state.part == "body":
                (cell_text if row_active else paragraph_text).append(text)
            elif capture and state.part.startswith(("header:", "footer:")):
                part_text.setdefault(state.part, []).append(text)

    def flush() -> None:
        if pending:
            emit(bytes(pending).decode(state.codec, errors="strict"))
            pending.clear()

    while index < len(data):
        byte = data[index]
        if byte == 123:
            if state.part == "empty_metadata":
                fail()
            fallback = 0
            flush()
            stack.append(state)
            state = replace(state)
            index += 1
        elif byte == 125:
            fallback = 0
            flush()
            if stack and state.part.startswith(("header:", "footer:")) and stack[-1].part != state.part:
                finish_part(state.part)
            if not stack:
                fail()
            state = stack.pop()
            index += 1
        elif byte == 92:
            index += 1
            symbol = data[index : index + 1]
            if symbol == b"'":
                value = int(data[index + 1 : index + 3], 16)
                if fallback:
                    fallback -= 1
                else:
                    pending.append(value)
                index += 3
                continue
            flush()
            if symbol in {b"\\", b"{", b"}", b"~", b"_", b"-"}:
                if fallback:
                    fallback -= 1
                else:
                    emit({b"~": "\u00a0", b"_": "\u2011", b"-": "\u00ad"}.get(symbol, symbol.decode()))
                index += 1
                continue
            if symbol in {b"\r", b"\n"}:
                # RTF escaped CR/LF is a paragraph, used by Apple's writer.
                if state.part == "body" and not row_active:
                    finish_paragraph()
                elif state.part.startswith(("header:", "footer:")):
                    finish_part(state.part)
                emit("\n", capture=row_active)
                if list_active:
                    list_paragraphs += 1
                list_active = False
                index += 1
                continue
            if symbol == b"*":
                index += 1
                continue
            word, index, number = _word(data, index)
            if state.part == "empty_metadata":
                fail()
            if fallback and word != "u":
                fallback -= 1
                continue
            if word in {"footnote", "chftn", "company", "manager", "sect"}:
                fail()
            if word == "ansicpg":
                if number not in {1251, 1252, 65001}:
                    fail()
                state.codec = state.ansi = f"cp{number}" if number != 65001 else "utf-8"
            elif word == "fonttbl":
                state.font_table = True
                state.part = "skip"
            elif state.font_table and word == "f":
                state.font = number
            elif state.font_table and word == "fcharset" and state.font is not None and number is not None:
                if fonts.setdefault(state.font, number) != number:
                    fail()
            elif word == "f" and number in fonts and state.part != "skip":
                state.codec = {
                    204: "cp1251",
                    161: "cp1253",
                    238: "cp1250",
                    162: "cp1254",
                    177: "cp1255",
                    178: "cp1256",
                    186: "cp1257",
                }.get(fonts[number], state.ansi)
            elif word == "plain" and fonts:
                state.codec = state.ansi
            elif word == "uc":
                state.uc = number if number is not None else 1
            elif word == "u":
                if number is None:
                    fail()
                emit(chr(number & 0xFFFF))
                fallback = state.uc
            elif state.part == "skip":
                continue
            elif word == "userprops":
                state.part = "empty_metadata"
            elif word in _SKIP:
                if word in {"ftnsep", "ftnsepc", "aftnsep", "aftnsepc"}:
                    separators[word] += 1
                state.part = "skip"
            elif word == "info":
                state.info, state.part = True, "info"
            elif word in _FIELDS:
                if not state.info:
                    fail()
                state.part = "info:" + _FIELDS[word]
                if state.part in texts:
                    fail()
                texts[state.part] = []
            elif word in _PARTS:
                if state.info:
                    fail()
                family = "header" if word.startswith("header") else "footer"
                parts_count[family] += 1
                state.part = f"{family}:{parts_count[family]}"
                texts[state.part] = []
                variant = "even" if word.endswith("l") else "first" if word.endswith("f") else "default"
                key = f"{family}:{variant}"
                if key in variant_parts:
                    fail()
                variant_parts[key] = state.part
            elif word in MERGE:
                if not grid or not row_active or pending_merge or row_cells or number is not None:
                    fail()
                pending_merge = word
            elif word == "itap" and number not in (0, 1):
                if not grid or number != 2 or not row_active:
                    fail()
                if not in_nested:
                    if any(flags) or (inner_rows and canonical("".join(cell_text))):
                        fail()
                    in_nested = True
                    if not inner_rows:
                        inner_prefix = "".join(cell_text)
                    cell_text.clear()
            elif word == "nestcell":
                if not in_nested or len(inner_values) >= 128:
                    fail()
                inner_values.append(canonical("".join(cell_text)))
                cell_text.clear()
                emit("\t", capture=False)
            elif word == "nesttableprops":
                nested = NEST.match(data, index - len(rb"{\*\nesttableprops"))
                if not grid or not nested or not in_nested or canonical("".join(cell_text)):
                    fail()
                coords = [int(x) for x in re.findall(rb"\\cellx([0-9]+)", nested[1])]
                if len(coords) != len(inner_values) or coords != sorted(set(coords)) or not coords[0]:
                    fail()
                grid.nested(len(row_cells), canonical(inner_prefix) if not inner_rows else "", inner_values, inner_rows)
                nested_cells.extend(inner_values)
                cell_text.clear()
                inner_values.clear()
                inner_rows += 1
                in_nested = False
                index = nested.end() - 1
            elif word == "trowd" or (word == "intbl" and not row_active and number != 0):
                if state.part != "body":
                    fail()
                if row_active:
                    if repeated is not None or not row_cells or canonical("".join(cell_text)):
                        fail()
                    repeated = []
                    continue
                flags.clear()
                boundaries.clear()
                finish_paragraph()
                row_active = True
                row_cells.clear()
                cell_text.clear()
                cells = 0
            elif word == "cellx":
                if number is None or not row_active:
                    fail()
                if repeated is not None:
                    repeated.append(number)
                else:
                    if grid and (number <= 0 or (boundaries and number <= boundaries[-1])):
                        fail()
                    flags.append(pending_merge)
                    pending_merge = ""
                    boundaries.append(number)
                    cells += 1
            elif word == "cell":
                if not row_active or repeated is not None or in_nested or pending_merge:
                    fail()
                if inner_rows:
                    cell_text[:0] = [inner_prefix, " ", " ".join(nested_cells), " "]
                    nested_cells.clear()
                    inner_rows = 0
                row_cells.append(canonical("".join(cell_text)))
                cell_text.clear()
                emit("\t", capture=False)
            elif word == "row":
                if repeated is not None:
                    if boundaries and repeated != boundaries:
                        fail()
                    cells = len(repeated)
                    repeated = None
                if not row_active or not cells or len(row_cells) != cells or canonical("".join(cell_text)):
                    fail()
                if pending_merge or in_nested or inner_rows:
                    fail()
                if grid:
                    if baseline and baseline != boundaries:
                        fail()
                    baseline = boundaries.copy()
                values = grid.source_row(flags, row_cells) if grid else tuple(row_cells)
                rows.append(len(values))
                body_blocks.append(("row", values))
                row_active = False
                emit("\n", capture=False)
            elif word in {"ls", "pn"}:
                list_active = True
            elif word == "par":
                if state.part.startswith(("header:", "footer:")):
                    finish_part(state.part)
                if state.part == "body" and not row_active:
                    finish_paragraph()
                if list_active:
                    list_paragraphs += 1
                list_active = False
                emit("\n", capture=row_active)
            elif word in _LITERAL:
                emit(_LITERAL[word])
        else:
            if byte not in {10, 13}:
                if fallback:
                    fallback -= 1
                else:
                    pending.append(byte)
            index += 1
    flush()
    if list_active:
        list_paragraphs += 1
    finish_paragraph()
    if row_active:
        fail()
    if stack or fallback:
        fail()
    decoded = {
        key: "".join(value).encode("utf-16-le", "surrogatepass").decode("utf-16-le") for key, value in texts.items()
    }
    metadata = {key[5:]: value for key, value in decoded.items() if key.startswith("info:")}
    if document.properties:
        # Never pass custom names or values to LibreOffice. The encrypted RTF
        # preserves both. DOCX core metadata carries only positional markers.
        markers = " ".join(f"[RTF_PROPERTY_{n}]" for n in range(1, len(document.properties) + 1))
        metadata["description"] = " ".join(filter(None, (metadata.get("description"), markers)))
    return Inventory(
        {key: value for key, value in decoded.items() if not key.startswith("info:")},
        metadata,
        rows,
        list_paragraphs,
        {key: decoded[part] for key, part in variant_parts.items()},
        grid.finish() if grid else (),
        dict(separators),
        tuple(body_blocks),
        {key: tuple(part_paragraphs.get(part, [])) for key, part in variant_parts.items()},
    )


def canonical(text: str) -> str:
    return " ".join(unicodedata.normalize("NFC", text).split())


def _paragraph_text(paragraph: etree._Element) -> str:
    pieces = []
    for node in paragraph.iter():
        if node.tag == f"{{{_W}}}t":
            pieces.append(node.text or "")
        elif node.tag in {f"{{{_W}}}br", f"{{{_W}}}cr"}:
            pieces.append("\n")
        elif node.tag == f"{{{_W}}}tab":
            pieces.append("\t")
        elif node.tag == f"{{{_W}}}noBreakHyphen":
            pieces.append("\u2011")
        elif node.tag == f"{{{_W}}}softHyphen":
            pieces.append("\u00ad")
    return "".join(pieces)


def converted_inventory(source: bytes) -> tuple[dict[str, str], list[int], int]:
    parts: dict[str, str] = {}
    rows, lists = [], 0
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        for name in archive.namelist():
            if name == "word/document.xml" or re.fullmatch(r"word/(?:header|footer)[0-9]+\.xml", name):
                root = _secure_parse(archive.read(name))
                text = " ".join(_paragraph_text(paragraph) for paragraph in root.iter(f"{{{_W}}}p"))
                key = (
                    "body"
                    if name == "word/document.xml"
                    else ("header" if "/header" in name else "footer") + ":" + name
                )
                parts[key] = text
                if name == "word/document.xml":
                    for row in root.findall(f"{{{_W}}}body/{{{_W}}}tbl/{{{_W}}}tr"):
                        rows.append(len(row.findall(f"{{{_W}}}tc")))
                    lists = len(root.findall(f".//{{{_W}}}p/{{{_W}}}pPr/{{{_W}}}numPr"))
    return parts, rows, lists


def install_metadata(source: bytes, metadata: dict[str, str]) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source)) as archive, zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as result:
        for name in archive.namelist():
            if name == "docProps/custom.xml":
                # Source properties were masked before conversion.
                # This part is generated by the converter, not source content.
                continue
            payload = archive.read(name)
            if name in {"[Content_Types].xml", "_rels/.rels"}:
                root = _secure_parse(payload)
                for element in list(root):
                    if (element.get("PartName") or element.get("Target") or "").lstrip("/") == "docProps/custom.xml":
                        root.remove(element)
                payload = etree.tostring(root, encoding="UTF-8", xml_declaration=True)
            if name == "docProps/core.xml":
                root = _secure_parse(payload)
                for local in _FIELDS.values():
                    tag = f"{{{_CP if local in {'lastModifiedBy', 'keywords', 'category'} else _DC}}}{local}"
                    element = root.find(tag)
                    if element is not None:
                        root.remove(element)
                    if local in metadata:
                        etree.SubElement(root, tag).text = metadata[local]
                payload = etree.tostring(root, encoding="UTF-8", xml_declaration=True)
            result.writestr(name, payload)
    return output.getvalue()


def header_variants(source: bytes, parts: dict[str, str]) -> dict[str, str]:
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        relationships = _secure_parse(archive.read("word/_rels/document.xml.rels"))
        targets = {element.get("Id"): element.get("Target", "") for element in relationships}
        document = _secure_parse(archive.read("word/document.xml"))
        sections = list(document.iter(f"{{{_W}}}sectPr"))
        if len(sections) > 1:
            fail()
        variants = {}
        for section in sections:
            for element in section:
                local = element.tag.rsplit("}", 1)[-1]
                if local not in {"headerReference", "footerReference"}:
                    continue
                family = local.removesuffix("Reference")
                target = targets.get(
                    element.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"), ""
                )
                part = target.lstrip("/") if target.startswith("/") else "word/" + target
                variants[f"{family}:{element.get(f'{{{_W}}}type', 'default')}"] = parts.get(f"{family}:{part}", "")
        return variants


def convert(data: bytes, workspace: Path) -> bytes:
    validate_rtf_input(data)
    field_scan = scan_rtf_for_external_fields(data)
    if not field_scan.complete or field_scan.findings:
        fail("rtf_active_content")
    expected = inventory(data)
    if not CONVERTER.is_file():
        fail("converter_unavailable")
    input_path, output_path = workspace / "source.rtf", workspace / "converted"
    document = prepare_document(data, RtfInputLimits())
    if document.pictures:
        from src.office.rtf_raster import LocalOCR, inspect_pictures  # noqa: PLC0415 - load native libraries only for raster jobs

        try:
            inspect_pictures(document.pictures, LocalOCR())
        except Exception:  # noqa: BLE001 - normalize codec and OCR failures
            fail()
    input_path.write_bytes(document.data)
    output_path.mkdir(mode=0o700)
    profile = workspace / "converter-profile"
    profile.mkdir(mode=0o700)
    # Disable macros and updates before opening any untrusted input. OS isolation
    # independently denies sockets and every path outside this job/runtime.
    (profile / "user").mkdir(mode=0o700)
    (profile / "user/registrymodifications.xcu").write_text(
        '<oor:items xmlns:oor="http://openoffice.org/2001/registry">'
        '<item oor:path="/org.openoffice.Office.Common/Security/Scripting">'
        '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>'
        '<prop oor:name="DisableActiveContent" oor:op="fuse"><value>true</value></prop>'
        '<prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>'
        "</oor:items>"
    )
    candidate = output_path / "source.docx"
    try:
        convert_with_kit(input_path, candidate, profile)
    except OSError, ValueError, ConverterError:
        fail("conversion_failed")
    if candidate.is_symlink() or not candidate.is_file() or candidate.stat().st_size > 25 * 1024**2:
        fail("conversion_failed")
    converted = candidate.read_bytes()
    refuse_external_relationships(converted)
    normalized = normalize_docx(install_metadata(converted, expected.metadata))
    verify_conversion(expected, normalized)
    return normalized


def refuse_external_relationships(source: bytes) -> None:
    """Independent bounded relationship barrier on raw converter output."""
    if scan_docx_for_external_links(source):
        fail("external_relationship")


def converted_body_blocks(source: bytes, grid: tuple[TextLayer, ...] = ()) -> tuple[tuple[str, tuple[str, ...]], ...]:
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        root = _secure_parse(archive.read("word/document.xml"))
    body = root.find(f"{{{_W}}}body")
    if body is None:
        fail("conversion_mismatch")
    if grid and docx_grid(body, _paragraph_text, canonical) != grid:
        fail("conversion_mismatch")
    blocks = []
    for node in body:
        if node.tag == f"{{{_W}}}p":
            text = canonical(_paragraph_text(node))
            if text:
                blocks.append(("paragraph", (text,)))
        elif node.tag == f"{{{_W}}}tbl":
            for row in node.findall(f"{{{_W}}}tr"):
                values = []
                for cell in row.findall(f"{{{_W}}}tc"):
                    if not grid and any(
                        cell.find(f".//{{{_W}}}{tag}") is not None for tag in ("tbl", "gridSpan", "vMerge", "hMerge")
                    ):
                        fail("conversion_mismatch")
                    values.append(canonical(" ".join(_paragraph_text(p) for p in cell.iter(f"{{{_W}}}p"))))
                blocks.append(("row", tuple(values)))
        elif list(node.iter(f"{{{_W}}}t")):
            fail("conversion_mismatch")
    return tuple(blocks)


def converted_variant_paragraphs(source: bytes) -> dict[str, tuple[str, ...]]:
    parts, _, _ = converted_inventory(source)
    references = header_variants(source, {key: key for key in parts})
    result = {}
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        for variant, key in references.items():
            if not key:
                result[variant] = ()
                continue
            root = _secure_parse(archive.read(key.split(":", 1)[1]))
            if root.find(f".//{{{_W}}}tbl") is not None:
                fail("conversion_mismatch")
            result[variant] = tuple(text for p in root.iter(f"{{{_W}}}p") if (text := canonical(_paragraph_text(p))))
    return result


def _verify_content(expected: Inventory, normalized: bytes) -> None:
    blocks = strict_inventory(normalized)
    actual_paragraphs = converted_variant_paragraphs(normalized)
    if any(actual_paragraphs.get(key, ()) != value for key, value in expected.variant_paragraphs.items()):
        fail("conversion_mismatch")
    if any(b["part"] in {"word/footnotes.xml", "word/endnotes.xml"} for b in blocks):
        fail("conversion_mismatch")
    if expected.body_blocks != converted_body_blocks(normalized, expected.grid):
        fail("conversion_mismatch")
    observed, rows, lists = converted_inventory(normalized)
    variants = header_variants(normalized, observed)
    if canonical(expected.parts.get("body", "")) != canonical(observed.get("body", "")):
        fail("conversion_mismatch")
    for family in ("header", "footer"):
        left = {
            canonical(text) for key, text in expected.parts.items() if key.startswith(family + ":") and canonical(text)
        }
        right = {canonical(text) for key, text in observed.items() if key.startswith(family + ":") and canonical(text)}
        if left != right:
            fail("conversion_mismatch")
    if expected.table_rows != rows or expected.list_paragraphs != lists:
        fail("conversion_mismatch")
    if any(canonical(variants.get(key, "")) != canonical(value) for key, value in expected.variants.items()):
        fail("conversion_mismatch")


@dataclass(frozen=True, slots=True)
class RedactedVerification:
    ok: bool
    reason: str | None
    counts: dict[str, int]
    missing_count: int
    extra_count: int
    has_table_mismatch: bool
    header_footer_mismatch: tuple[str, ...]
    metadata_fields_with_diff: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class VerificationResult:
    ok: bool
    reason: str | None
    missing_paragraphs: tuple[int, ...]
    extra_paragraphs: tuple[int, ...]
    table_mismatch: bool
    header_footer_mismatch: tuple[str, ...]
    list_count_diff: int
    metadata_diff: dict[str, tuple[str | None, str | None]] = field(repr=False)
    redacted: RedactedVerification


def verify_conversion_result(expected: Inventory, normalized: bytes) -> VerificationResult:
    """Compare immutable content once; only the redacted projection is publishable."""
    _verify_content_status = None
    try:
        _verify_content(expected, normalized)
    except OfficeContentError:
        _verify_content_status = "conversion_mismatch"
    observed, rows, lists = converted_inventory(normalized)
    try:
        blocks = converted_body_blocks(normalized, expected.grid)
    except OfficeContentError:
        if not expected.grid:
            raise
        blocks = ()
    left = [b[1][0] for b in expected.body_blocks if b[0] == "paragraph"]
    right = [b[1][0] for b in blocks if b[0] == "paragraph"]
    if max(len(left), len(right)) > 5000:
        fail("unsupported_content")
    missing, extra = [], []
    for tag, a, b, c, d in SequenceMatcher(None, left, right, autojunk=False).get_opcodes():
        if tag != "equal":
            missing.extend(range(a, b))
            extra.extend(range(c, d))
    table_mismatch = [b for b in expected.body_blocks if b[0] == "row"] != [b for b in blocks if b[0] == "row"]
    variants = header_variants(normalized, observed)
    actual_paragraphs = converted_variant_paragraphs(normalized)
    shifted = tuple(
        sorted(
            k
            for k in expected.variants
            if canonical(expected.variants[k]) != canonical(variants.get(k, ""))
            or expected.variant_paragraphs.get(k, ()) != actual_paragraphs.get(k, ())
        )
    )
    with zipfile.ZipFile(io.BytesIO(normalized)) as archive:
        core = _secure_parse(archive.read("docProps/core.xml"))
    metadata_diff = {}
    for key, source_value in expected.metadata.items():
        target = next((node.text or "" for node in core if node.tag.rsplit("}", 1)[-1] == key), None)
        if target != source_value:
            metadata_diff[key] = (source_value, target)
    reason = (
        "table_mismatch"
        if table_mismatch
        else "header_footer_shift"
        if shifted
        else "text_loss"
        if missing or extra
        else "metadata_mismatch"
        if metadata_diff
        else "list_count_diff"
        if lists != expected.list_paragraphs
        else _verify_content_status
    )
    redacted = RedactedVerification(
        ok=reason is None,
        reason=reason,
        counts={
            "source_paragraphs": len(left),
            "converted_paragraphs": len(right),
            "source_rows": len(expected.table_rows),
            "converted_rows": len(rows),
        },
        missing_count=len(missing),
        extra_count=len(extra),
        has_table_mismatch=table_mismatch,
        header_footer_mismatch=shifted,
        metadata_fields_with_diff=tuple(sorted(metadata_diff)),
    )
    return VerificationResult(
        ok=reason is None,
        reason=reason,
        missing_paragraphs=tuple(missing),
        extra_paragraphs=tuple(extra),
        table_mismatch=table_mismatch,
        header_footer_mismatch=shifted,
        list_count_diff=lists - expected.list_paragraphs,
        metadata_diff=metadata_diff,
        redacted=redacted,
    )


def verify_conversion(expected: Inventory, normalized: bytes) -> None:
    """Keep the raising contract so existing callers cannot ignore a refusal."""
    result = verify_conversion_result(expected, normalized)
    if not result.ok:
        fail("conversion_mismatch")


inventory_rtf = inventory
