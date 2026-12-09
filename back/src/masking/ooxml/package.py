"""
OPC package inventory and namespace-aware text-node transformer (§6.1–6.4).

No hardcoded namespace prefixes: parts are resolved through
`[Content_Types].xml` and relationship files via QName/URI. XML is parsed with
`defusedxml.lxml` (no external entities, no network). Text nodes are collected
per logical container (`w:p` or a whole metadata/relationship part) in document
order; a detected entity spanning several nodes becomes ONE placeholder. Only
modified ZIP entries are re-serialized — all other entries are copied verbatim.
"""

import io
import itertools
import re
import zipfile
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from defusedxml.lxml import fromstring as safe_fromstring

from src.masking.config import get_config
from src.masking.money import detect_money
from src.masking.review_ranges import source_grapheme_boundaries, validate_source_range

# lxml ships no PEP 561 type information; a dynamic import keeps static type
# checkers quiet while still using lxml's serializer/QName helpers at runtime.
etree = __import__("lxml.etree", fromlist=["etree"])

# --- Namespaces by URI (prefix-independent) ---------------------------------
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PR = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"
CP = "http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
DC = "http://purl.org/dc/elements/1.1/"
DCTERMS = "http://purl.org/dc/terms/"
DCMITYPE = "http://purl.org/dc/dcmitype/"
EP = "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"
VT = "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"

#: Text-bearing element QNames whose .text carries user-visible content.
_TEXT_TAGS: frozenset[str] = frozenset(
    {
        f"{{{W}}}t",
        f"{{{W}}}delText",
        f"{{{A}}}t",
        # Core properties (dc:creator, cp:lastModifiedBy, dc:title, …)
        f"{{{DC}}}creator",
        f"{{{DC}}}title",
        f"{{{DC}}}subject",
        f"{{{DC}}}description",
        f"{{{CP}}}lastModifiedBy",
        f"{{{CP}}}keywords",
        f"{{{CP}}}category",
        f"{{{DCTERMS}}}created",
        f"{{{DCTERMS}}}modified",
        # Extended properties: Company / Manager
        f"{{{EP}}}Company",
        f"{{{EP}}}Manager",
    }
)

#: Attribute allowlist for drawing alternative text (§6.2 item 10).
_TEXT_ATTRS: frozenset[tuple[str, str]] = frozenset(
    {
        (f"{{{WP}}}docPr", "descr"),
        (f"{{{WP}}}docPr", "title"),
        (f"{{{WP}}}docPr", "name"),
    }
)

#: Logical paragraph containers: text nodes are grouped by the closest `w:p`.
_PARAGRAPH_TAG = f"{{{W}}}p"
#: Relationship parts: external Target may contain an email/URL (§6.2 item 3).
_RELS_TAG = f"{{{PR}}}Relationship"
_HYPERLINK_TAG = f"{{{W}}}hyperlink"

#: Text-bearing part categories keyed by relationship type URI / name.
_CATEGORY_BY_PART: dict[str, str] = {
    "word/document.xml": "main_document",
    "word/footnotes.xml": "footnotes",
    "word/endnotes.xml": "endnotes",
    "word/comments.xml": "comments",
    "docProps/core.xml": "core_properties",
    "docProps/app.xml": "app_properties",
}

_REL_TYPES: dict[str, str] = {
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header": "headers_footers",
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer": "headers_footers",
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes": "footnotes",
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes": "endnotes",
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments": "comments",
}


class OoxmlPackageError(ValueError):
    """A package is malformed, unsafe or contains unprocessable content."""


class _ReviewMasker(Protocol):
    def detect(
        self,
        text: str,
        *,
        prefilter: bool,
        include_amounts: bool,
        amount_context: str = "",
        amount_table_context: str = "",
    ) -> list[Any]: ...


class _ReviewKeys(Protocol):
    def placeholder(self, label: str, text: str) -> str: ...


@dataclass(frozen=True, slots=True)
class PartCategory:
    name: str
    disposition: str  # "process" | "copy" | "reject"


@dataclass(frozen=True, slots=True)
class ProcessedPart:
    name: str
    category: str
    text_nodes: int


@dataclass(slots=True)
class CoverageReport:
    processed_parts: list[str] = field(default_factory=list)
    processed: list[ProcessedPart] = field(default_factory=list)
    unprocessed_text_parts: list[str] = field(default_factory=list)
    rejected_parts: list[str] = field(default_factory=list)

    def as_manifest(self) -> dict[str, Any]:
        return {
            "processed_parts": sorted(set(self.processed_parts)),
            "unprocessed_text_parts": sorted(set(self.unprocessed_text_parts)),
            "rejected_parts": sorted(set(self.rejected_parts)),
            "raster_image_ocr": "not_performed",
        }


@dataclass(frozen=True, slots=True)
class _Part:
    name: str
    data: bytes
    category: str
    is_xml: bool


def _qname(tag: str, uri: str) -> str:
    return f"{{{uri}}}{tag}"


def _local(tag: str) -> str:
    return etree.QName(tag).localname


def _secure_parse(data: bytes) -> etree._Element:
    """Parse one XML part with external entities disabled and bounded size."""
    if len(data) > 32 * 1024 * 1024:
        msg = "Слишком большая XML-часть документа."
        raise OoxmlPackageError(msg)
    try:
        return safe_fromstring(data, forbid_dtd=True, forbid_entities=True)
    except Exception as error:
        msg = "Документ содержит некорректную или небезопасную XML-часть."
        raise OoxmlPackageError(msg) from error


def _content_types(archive: zipfile.ZipFile) -> dict[str, str]:
    """Part name → content type, resolved by URI (no prefix assumptions)."""
    try:
        root = _secure_parse(archive.read("[Content_Types].xml"))
    except KeyError as error:
        msg = "Пакет DOCX не содержит [Content_Types].xml."
        raise OoxmlPackageError(msg) from error
    result: dict[str, str] = {}
    for element in root:
        if _local(element.tag) == "Override":
            name = element.get("PartName", "").lstrip("/")
            ctype = element.get("ContentType", "")
            if name:
                result[name] = ctype
    return result


def _relationships(archive: zipfile.ZipFile, part_name: str) -> list[tuple[str, str, str]]:
    """(Type, Target, TargetMode) triples of one part's .rels, by QName."""
    if part_name == "":
        rels_path = "_rels/.rels"
    else:
        parent, _, leaf = part_name.rpartition("/")
        rels_path = f"{parent}/_rels/{leaf}.rels" if parent else f"_rels/{leaf}.rels"
    try:
        root = _secure_parse(archive.read(rels_path))
    except KeyError:
        return []
    result: list[tuple[str, str, str]] = []
    for element in root:
        if element.tag == _RELS_TAG:
            result.append(
                (
                    element.get("Type", ""),
                    element.get("Target", ""),
                    element.get("TargetMode", ""),
                )
            )
    return result


def _resolve(base: str, target: str) -> str:
    if target.startswith("/"):
        return target.lstrip("/")
    parts = (base.rpartition("/")[0] + "/" + target).split("/")
    stack: list[str] = []
    for part in parts:
        if part in ("", "."):
            continue
        if part == "..":
            if stack:
                stack.pop()
        else:
            stack.append(part)
    return "/".join(stack)


def build_inventory(data: bytes) -> tuple[list[_Part], CoverageReport]:
    """
    Deterministic OPC inventory, resolved by URI.

    Content type, relationship type, part name, processor and disposition
    (§6.1). Shared parts are listed exactly once.
    """
    coverage = CoverageReport()
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as error:
        msg = "Файл не является корректным DOCX (повреждённый архив)."
        raise OoxmlPackageError(msg) from error
    with archive:
        names = {info.filename for info in archive.infolist() if not info.is_dir()}
        if "[Content_Types].xml" not in names or "word/document.xml" not in names:
            msg = "Файл не является корректным DOCX (отсутствуют части пакета Word)."
            raise OoxmlPackageError(msg)
        _content_types(archive)

        # Root + main-document relationships decide which parts are text-bearing,
        # by Type URI (not filename guesses). Shared parts appear once.
        by_name: dict[str, tuple[str, str]] = {}
        for owner in ("", "word/document.xml"):
            for rel_type, target, mode in _relationships(archive, owner):
                resolved = _resolve("word/document.xml", target)
                if resolved in names:
                    by_name[resolved] = (_REL_TYPES.get(rel_type, "other"), mode)
        for name in names:
            if name.startswith("word/") and name.endswith((".xml", ".rels")):
                by_name.setdefault(name, ("other", ""))
        for name in names:
            if name.startswith("docProps/") and name.endswith(".xml"):
                by_name.setdefault(name, ("other", ""))
        # Relationships files themselves carry external targets (and their own
        # parts' rels may contain hyperlinks).
        for name in names:
            if name.endswith(".rels"):
                by_name.setdefault(name, ("relationships", "Internal"))
        by_name.setdefault("word/document.xml", (_CATEGORY_BY_PART["word/document.xml"], ""))

        parts: list[_Part] = []
        for name in sorted(names):
            if name == "[Content_Types].xml":
                parts.append(_Part(name, archive.read(name), "content_types", is_xml=True))
                continue
            rel_category, _mode = by_name.get(name, ("other", ""))
            category = _CATEGORY_BY_PART.get(name, rel_category)
            is_xml = name.endswith((".xml", ".rels"))
            if name.endswith((".png", ".jpeg", ".jpg", ".gif", ".bmp", ".emf", ".wmf")):
                # Raster/vector pixels are untouched — documented limitation
                # (§6.4), not an unprocessed *text* part and never a blocker.
                parts.append(_Part(name, archive.read(name), "media", is_xml=False))
                continue
            if name.endswith(".bin") or "/embeddings/" in name:
                # Embedded OLE/binary packages cannot be inspected safely.
                coverage.rejected_parts.append("embedded_objects")
                parts.append(_Part(name, archive.read(name), "embedded_object", is_xml=False))
                continue
            if is_xml:
                parts.append(_Part(name, archive.read(name), category, is_xml=True))
            else:
                parts.append(_Part(name, archive.read(name), "other_binary", is_xml=False))
    return parts, coverage


@dataclass(slots=True)
class _TextRef:
    """One editable text slice: an element's .text or an allowed attribute."""

    element: etree._Element
    is_attribute: bool = False
    attr_name: str = ""

    def get(self) -> str:
        if self.is_attribute:
            return self.element.get(self.attr_name) or ""
        return self.element.text or ""

    def set(self, value: str) -> None:
        if self.is_attribute:
            self.element.set(self.attr_name, value)
        else:
            self.element.text = value


@dataclass(slots=True)
class _Container:
    """A logical paragraph (or whole small part) with its ordered text refs."""

    refs: list[_TextRef]
    part_name: str
    category: str
    paragraph_index: int | None = None
    amount_context: str = ""
    amount_table_context: str = ""

    def text(self) -> str:
        return "".join(ref.get() for ref in self.refs)


def _paragraph_amount_context(root: etree._Element, *, review_mode: bool) -> dict[etree._Element, tuple[str, str]]:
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
                    if review_mode and _in_deleted_revision(descendant):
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

    for table in (element for element in root.iter() if element.tag == f"{{{W}}}tbl"):
        rows = [child for child in table if child.tag == f"{{{W}}}tr"]
        if any(
            element.tag in {f"{{{W}}}gridSpan", f"{{{W}}}vMerge"}
            or (element.tag == f"{{{W}}}tbl" and element is not table)
            for element in table.iter()
        ):
            continue
        if len(rows) < 2:
            continue
        row_cells = [[child for child in row if child.tag == f"{{{W}}}tc"] for row in rows]
        if not row_cells or not row_cells[0]:
            continue
        if shifted_row(rows[0]):
            continue
        first_row = row_cells[0]
        header_values: list[list[str]] = []
        for row_index, header_row in enumerate(row_cells[:2]):
            if shifted_row(rows[row_index]) or len(header_row) != len(first_row):
                break
            if any(
                any(descendant.tag in {f"{{{W}}}gridSpan", f"{{{W}}}vMerge"} for descendant in cell.iter())
                or any(descendant.tag == f"{{{W}}}tbl" for descendant in cell.iter() if descendant is not cell)
                for cell in header_row
            ):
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
        monetary = sum(
            bool(re.search(r"(?i)цена|сумм|стоимост|итого|всего|к оплате|ндс", value))
            and not bool(re.search(r"(?i)%|ставк|кол-?во|количество|единиц|описани|номер|^№", value))
            for value in combined
        )
        if monetary < 1:
            continue
        for source_row, row in zip(rows[len(header_values) :], row_cells[len(header_values) :], strict=True):
            if shifted_row(source_row) or len(row) != len(combined):
                continue
            for index, cell in enumerate(row):
                heading = combined[index]
                if not heading or not re.search(r"(?i)цена|сумм|стоимост|итого|всего|к оплате|ндс", heading):
                    continue
                if re.search(r"(?i)%|ставк|кол-?во|количество|единиц|описани|номер|^№", heading):
                    continue
                for paragraph in (item for item in cell.iter() if item.tag == _PARAGRAPH_TAG):
                    contexts[paragraph] = (heading, " | ".join(value for value in combined if value))
    return contexts


def _containers(root: etree._Element, part_name: str, category: str, *, review_mode: bool = False) -> list[_Container]:
    """
    Collect editable text refs grouped by logical container.

    Namespace URIs (not prefixes) drive tag matching, so a document using a
    default namespace or custom prefixes is processed identically. Shared parts
    are listed once by `build_inventory`, so no double processing occurs.
    """
    result: list[_Container] = []
    by_para: dict[etree._Element, list[_TextRef]] = {}
    paragraph_ordinals = {
        element: index for index, element in enumerate(item for item in root.iter() if item.tag == _PARAGRAPH_TAG)
    }
    amount_contexts = _paragraph_amount_context(root, review_mode=review_mode)
    standalone: list[_TextRef] = []

    for element in root.iter():
        tag = element.tag if isinstance(element.tag, str) else ""
        if tag in _TEXT_TAGS and element.text:
            if review_mode and _in_deleted_revision(element):
                continue
            para = _closest_paragraph(element)
            if para is None:
                standalone.append(_TextRef(element))
            else:
                by_para.setdefault(para, []).append(_TextRef(element))
        for attr_tag, attr_name in _TEXT_ATTRS:
            if tag == attr_tag and element.get(attr_name):
                para = _closest_paragraph(element)
                ref = _TextRef(element, is_attribute=True, attr_name=attr_name)
                if para is None:
                    standalone.append(ref)
                else:
                    by_para.setdefault(para, []).append(ref)
        # Relationship Target attributes: external URLs / mailto: (§6.2 item 3).
        if tag == _RELS_TAG and element.get("TargetMode") == "External":
            value = element.get("Target", "")
            if value:
                standalone.append(_TextRef(element, is_attribute=True, attr_name="Target"))

    # Keep paragraph groups in document order (dict preserves insertion order,
    # which follows root.iter() document order).
    for para, refs in by_para.items():
        if refs:
            result.append(
                _Container(
                    refs=refs,
                    part_name=part_name,
                    category=category,
                    paragraph_index=paragraph_ordinals.get(para),
                    amount_context=amount_contexts.get(para, ("", ""))[0],
                    amount_table_context=amount_contexts.get(para, ("", ""))[1],
                )
            )
    # Standalone refs are INDEPENDENT values (docProps fields, external
    # relationship targets, paragraph-less text). Concatenating them into one
    # container would create false entities that span field boundaries — e.g.
    # dc:creator «Иван Петров» + cp:lastModifiedBy «Иван Петров» becomes
    # «Иван ПетровИван», producing a nonsensical key. One ref = one container.
    for ref in standalone:
        result.append(_Container(refs=[ref], part_name=part_name, category=category))
    return result


def _in_deleted_revision(element: etree._Element) -> bool:
    current: etree._Element | None = element
    while current is not None:
        if isinstance(current.tag, str) and _local(current.tag) in {"del", "moveFrom"}:
            return True
        current = current.getparent()
    return False


def _node_ranges(container: _Container, start: int, end: int) -> list[dict[str, int]]:
    """Return the exact text-node slices covered by a logical-container span."""
    ranges: list[dict[str, int]] = []
    cursor = 0
    for index, ref in enumerate(container.refs):
        length = len(ref.get())
        left, right = max(start, cursor), min(end, cursor + length)
        if left < right:
            ranges.append({"node_index": index, "start": left - cursor, "end": right - cursor})
        cursor += length
    return ranges


def review_package(
    data: bytes,
    masker: _ReviewMasker,
    *,
    include_amounts: bool = False,
    progress: Callable[[int], None] | None = None,
    paragraph_count: int = 0,
) -> tuple[list[dict[str, Any]], CoverageReport]:
    """Detect candidates without modifying the source OPC package."""
    parts, coverage = build_inventory(data)
    if any(part.name.startswith("customXml/") and part.is_xml for part in parts):
        coverage.unprocessed_text_parts.append("custom_xml")
    if coverage.rejected_parts:
        msg = "Документ содержит неподдерживаемое вложенное содержимое, которое нельзя безопасно обработать."
        raise OoxmlPackageError(msg)
    proposals: list[dict[str, Any]] = []
    last_progress = -1
    for part in parts:
        if not part.is_xml or part.category in ("content_types", "media", "embedded_object", "other_binary"):
            continue
        root = _secure_parse(part.data)
        if part.category in {"comments", "core_properties", "app_properties"}:
            continue
        for container_index, container in enumerate(_containers(root, part.name, part.category, review_mode=True)):
            if progress and part.name == "word/document.xml" and container.paragraph_index is not None:
                # The route uses the same streaming paragraph counter to decide
                # whether this document needs a job. Keep the public value
                # monotonic and reserve the last 10% for non-body parts/archive.
                value = min(90, (container.paragraph_index + 1) * 90 // max(paragraph_count, 1))
                if value > last_progress:
                    progress(value)
                    last_progress = value
            if container.paragraph_index is None:
                continue
            text = container.text()
            if not text.strip():
                continue
            for entity in masker.detect(
                text,
                prefilter=True,
                include_amounts=include_amounts,
                amount_context=container.amount_context,
                amount_table_context=container.amount_table_context,
            ):
                proposal_id = f"{part.name}:{container_index}:{entity.start}:{entity.end}"
                proposals.append(
                    {
                        "id": proposal_id,
                        "part": part.name,
                        "category": part.category,
                        "container_index": container_index,
                        "paragraph_index": container.paragraph_index,
                        "container_text": text,
                        "node_ranges": _node_ranges(container, entity.start, entity.end),
                        "label": entity.label,
                        "text": entity.text,
                        "start": entity.start,
                        "end": entity.end,
                        "checksum_valid": entity.checksum_valid,
                        "context_found": entity.context_found,
                        "detail_kind": entity.detail_kind,
                        "dictionary_match": entity.dictionary_match,
                        "mask_ranges": [
                            {"start": start, "end": end}
                            for start, end in (entity.mask_ranges or ((entity.start, entity.end),))
                        ],
                        "money_reason": entity.money_reason,
                        "money_role": entity.money_role,
                        "money_status": entity.money_status,
                        "money_canonical": entity.money_canonical,
                        "money_currency": entity.money_currency,
                        "money_warning": entity.money_warning,
                    }
                )
    if progress and last_progress < 90:
        progress(90)
    return proposals, coverage


def _normalize_review_text(value: str) -> str:
    return " ".join(value.casefold().replace("\u00a0", " ").replace("\u202f", " ").split())


def _review_container_texts(data: bytes, *, normalize: bool = True) -> dict[tuple[str, int], str]:
    """Read normalized editable review text once per structural container."""
    parts, coverage = build_inventory(data)
    if coverage.rejected_parts:
        raise OoxmlPackageError(
            "Документ содержит неподдерживаемое вложенное содержимое, которое нельзя безопасно обработать."
        )
    result: dict[tuple[str, int], str] = {}
    for part in parts:
        if not part.is_xml or part.category in {
            "content_types",
            "media",
            "embedded_object",
            "other_binary",
            "comments",
            "core_properties",
            "app_properties",
        }:
            continue
        root = _secure_parse(part.data)
        for container_index, container in enumerate(_containers(root, part.name, part.category, review_mode=True)):
            result[(part.name, container_index)] = (
                _normalize_review_text(container.text()) if normalize else container.text()
            )
    return result


def locate_review_selection(
    data: bytes,
    *,
    container_text: str,
    text: str,
    start: int,
    end: int,
    label: str,
    part_name: str | None = None,
    container_index: int | None = None,
) -> dict[str, Any]:
    """Resolve a reviewer-selected span to one exact OOXML text container."""
    if label not in get_config().label_ids():
        raise ValueError("Выбран неизвестный тип данных.")
    validate_source_range(container_text, start, end)
    if not text or start < 0 or end <= start or end > len(container_text) or container_text[start:end] != text:
        raise ValueError("Выделенный фрагмент не совпадает с текстом документа.")

    selected_part, selected_index = part_name, container_index
    parts, coverage = build_inventory(data)
    if coverage.rejected_parts:
        msg = "Документ содержит неподдерживаемое вложенное содержимое, которое нельзя безопасно обработать."
        raise OoxmlPackageError(msg)
    matches: list[tuple[_Part, int, _Container]] = []
    for part in parts:
        if not part.is_xml or part.category in ("content_types", "media", "embedded_object", "other_binary"):
            continue
        if part.category in {"comments", "core_properties", "app_properties"}:
            continue
        root = _secure_parse(part.data)
        for index, container in enumerate(_containers(root, part.name, part.category, review_mode=True)):
            if (
                (selected_part is None or part.name == selected_part)
                and (selected_index is None or index == selected_index)
                and container.paragraph_index is not None
                and container.text() == container_text
            ):
                matches.append((part, index, container))

    if len(matches) != 1:
        raise ValueError("Выделение не удалось однозначно сопоставить с абзацем DOCX.")

    part, container_index, container = matches[0]
    proposal: dict[str, Any] = {
        "id": f"{part.name}:{container_index}:{start}:{end}",
        "part": part.name,
        "category": part.category,
        "container_index": container_index,
        "paragraph_index": container.paragraph_index,
        "container_text": container_text,
        "node_ranges": _node_ranges(container, start, end),
        "label": label,
        "text": text,
        "start": start,
        "end": end,
    }

    if label == "amount":
        contained = [
            candidate
            for candidate in detect_money(
                container_text, table_header=container.amount_context, table_context=container.amount_table_context
            )
            if start <= candidate.start and candidate.end <= end
        ]
        if len(contained) == 1:
            candidate = contained[0]
            proposal.update(
                money_canonical=candidate.canonical,
                money_currency=candidate.currency,
                money_role=candidate.role,
                money_reason=candidate.reason,
                money_status=candidate.status,
                money_warning=candidate.warning,
            )
    return proposal


def search_review_text(data: bytes, *, text: str, label: str) -> list[dict[str, Any]]:
    """Find every case-insensitive occurrence in editable OOXML text containers."""
    if label not in get_config().label_ids():
        raise ValueError("Выбран неизвестный тип данных.")
    query = text.strip()
    if not query:
        raise ValueError("Введите текст для поиска.")

    parts, coverage = build_inventory(data)
    if coverage.rejected_parts:
        msg = "Документ содержит неподдерживаемое вложенное содержимое, которое нельзя безопасно обработать."
        raise OoxmlPackageError(msg)

    proposals: list[dict[str, Any]] = []
    needle = query.casefold()
    for part in parts:
        if not part.is_xml or part.category in ("content_types", "media", "embedded_object", "other_binary"):
            continue
        if part.category in {"comments", "core_properties", "app_properties"}:
            continue
        root = _secure_parse(part.data)
        for container_index, container in enumerate(_containers(root, part.name, part.category, review_mode=True)):
            container_text = container.text()
            folded: list[str] = []
            source_starts: list[int] = []
            source_ends: list[int] = []
            for source_index, character in enumerate(container_text):
                for folded_character in character.casefold():
                    folded.append(folded_character)
                    source_starts.append(source_index)
                    source_ends.append(source_index + 1)
            folded_text = "".join(folded)
            offset = 0
            while (found := folded_text.find(needle, offset)) >= 0:
                folded_end = found + len(needle)
                start = source_starts[found]
                end = source_ends[folded_end - 1]
                match_text = container_text[start:end]
                proposals.append(
                    {
                        "id": f"{part.name}:{container_index}:{start}:{end}",
                        "part": part.name,
                        "category": part.category,
                        "container_index": container_index,
                        "paragraph_index": container.paragraph_index,
                        "container_text": container_text,
                        "node_ranges": _node_ranges(container, start, end),
                        "label": label,
                        "text": match_text,
                        "start": start,
                        "end": end,
                    }
                )
                if len(proposals) > 10_000:
                    raise ValueError("Найдено слишком много совпадений. Уточните запрос.")
                offset = folded_end
    return proposals


def _strip_review_history(root: etree._Element) -> None:
    """Remove tracked revisions and comment markers before final export."""
    remove_names = {
        "del",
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


def _serialize_package(
    data: bytes,
    edited: dict[str, bytes],
    *,
    removed: set[str] | None = None,
) -> bytes:
    removed_names = removed or set()
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as source, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        infos = {info.filename: info for info in source.infolist() if not info.is_dir()}
        for name in sorted(infos):
            if name in removed_names:
                continue
            info = infos[name]
            payload = edited.get(name, source.read(name))
            clone = zipfile.ZipInfo(name, date_time=info.date_time)
            clone.compress_type = info.compress_type
            clone.external_attr = info.external_attr
            clone.internal_attr = info.internal_attr
            clone.create_system = info.create_system
            target.writestr(clone, payload)
    return out.getvalue()


def apply_review_package(
    data: bytes, decisions: list[dict[str, Any]], keys: _ReviewKeys
) -> tuple[bytes, list[dict[str, Any]], CoverageReport]:
    """Apply accepted spans after verifying each locator against the uploaded source."""
    parts, coverage = build_inventory(data)
    if any(part.name.startswith("customXml/") and part.is_xml for part in parts):
        coverage.unprocessed_text_parts.append("custom_xml")
    if coverage.rejected_parts:
        msg = "Документ содержит неподдерживаемое вложенное содержимое, которое нельзя безопасно обработать."
        raise OoxmlPackageError(msg)
    selected = [item for item in decisions if item.get("accepted") is True]
    by_part: dict[str, dict[int, list[dict[str, Any]]]] = {}
    for item in selected:
        by_part.setdefault(str(item["part"]), {}).setdefault(int(item["container_index"]), []).append(item)

    expected_after: dict[tuple[str, int], str] = {}
    edited: dict[str, bytes] = {}
    all_entities: list[dict[str, Any]] = []
    removed: set[str] = set()
    known_names = {part.name for part in parts}
    if any(part not in known_names for part in by_part):
        raise ValueError("Предложения не соответствуют исходному документу.")

    for part in parts:
        if not part.is_xml or part.category in ("content_types", "media", "embedded_object", "other_binary"):
            continue
        root = _secure_parse(part.data)
        containers = _containers(root, part.name, part.category, review_mode=True)
        changed = False
        for index, items in by_part.get(part.name, {}).items():
            if index < 0 or index >= len(containers):
                raise ValueError("Предложения не соответствуют исходному документу.")
            container = containers[index]
            if container.paragraph_index is None:
                raise ValueError("Выделите фрагмент внутри одного абзаца.")
            text = container.text()
            grapheme_boundaries = source_grapheme_boundaries(text)
            local: list[tuple[int, int, str]] = []
            money_by_span = None
            card_ranges = sorted((int(item["start"]), int(item["end"])) for item in items)
            if any(current[0] < previous[1] for previous, current in itertools.pairwise(card_ranges)):
                raise ValueError("Принятые фрагменты пересекаются.")
            for item in items:
                start, end = int(item["start"]), int(item["end"])
                label, expected = str(item["label"]), str(item["text"])
                validate_source_range(text, start, end, boundaries=grapheme_boundaries)
                if label not in get_config().label_ids():
                    raise ValueError("Предложение содержит неизвестный тип данных.")
                if start < 0 or end <= start or end > len(text) or text[start:end] != expected:
                    raise ValueError("Фрагмент изменился относительно исходного документа.")
                manual = item.get("review_kind") == "manual"
                if manual and item.get("mask_ranges"):
                    raise ValueError("Для ручного фрагмента нельзя использовать автоматические поддиапазоны.")
                raw_ranges = item.get("mask_ranges") or [{"start": start, "end": end}]
                checked_ranges: list[tuple[int, int]] = []
                for raw_range in raw_ranges:
                    range_start, range_end = int(raw_range["start"]), int(raw_range["end"])
                    validate_source_range(text, range_start, range_end, boundaries=grapheme_boundaries)
                    if range_start < start or range_end <= range_start or range_end > end:
                        raise ValueError("Границы денежного фрагмента не совпадают с предложением.")
                    if text[range_start:range_end] == "":
                        raise ValueError("Пустой денежный фрагмент нельзя заменить.")
                    checked_ranges.append((range_start, range_end))
                checked_ranges.sort()
                if any(current[0] < previous[1] for previous, current in itertools.pairwise(checked_ranges)):
                    raise ValueError("Части предложения пересекаются.")
                if (
                    label == "amount"
                    and not manual
                    and (item.get("mask_ranges") or item.get("review_kind") == "automatic")
                ):
                    if money_by_span is None:
                        money_by_span = {
                            (candidate.start, candidate.end): candidate
                            for candidate in detect_money(
                                text,
                                table_header=container.amount_context,
                                table_context=container.amount_table_context,
                            )
                        }
                    source_candidate = money_by_span.get((start, end))
                    if (
                        source_candidate is None
                        or not item.get("mask_ranges")
                        or tuple(checked_ranges) != tuple(source_candidate.mask_ranges)
                    ):
                        raise ValueError("Границы денежной суммы не соответствуют исходному предложению.")
                for range_start, range_end in checked_ranges:
                    value = text[range_start:range_end]
                    local.append((range_start, range_end, keys.placeholder(label, value)))
                    all_entities.append(
                        {
                            "label": label,
                            "text": value,
                            "start": range_start,
                            "end": range_end,
                            "part": part.name,
                            "container_index": index,
                        }
                    )
            ordered = sorted(local)
            if any(current[0] < previous[1] for previous, current in itertools.pairwise(ordered)):
                raise ValueError("Принятые фрагменты пересекаются.")
            expected_text = text
            for left, right, replacement in sorted(local, reverse=True):
                expected_text = expected_text[:left] + replacement + expected_text[right:]
            expected_after[(part.name, index)] = expected_text
            _rewrite_container(container, local)
            changed = True
        if part.name.startswith("docProps/") and part.is_xml:
            for element in root.iter():
                element.text = None
                for attr in list(element.attrib):
                    element.attrib[attr] = ""
            changed = True
        if part.name.endswith(".rels"):
            for element in list(root):
                if element.tag == _RELS_TAG and "/comments" in element.get("Type", ""):
                    target = element.get("Target", "")
                    owner = (
                        part.name.rsplit("/_rels/", 1)[0] + "/" + part.name.rsplit("/", 1)[1][:-5]
                        if "/_rels/" in part.name
                        else ""
                    )
                    removed.add(_resolve(owner, target))
                    root.remove(element)
                    changed = True
        else:
            before = etree.tostring(root)
            _strip_review_history(root)
            if etree.tostring(root) != before:
                changed = True
        if part.name == "[Content_Types].xml":
            for element in list(root):
                if _local(element.tag) == "Override" and element.get("PartName", "").lstrip("/") in removed:
                    root.remove(element)
                    changed = True
        if changed:
            edited[part.name] = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
            coverage.processed_parts.append(part.category)
            coverage.processed.append(ProcessedPart(part.name, part.category, len(containers)))
    if removed:
        content_part = next(part for part in parts if part.name == "[Content_Types].xml")
        types_root = _secure_parse(content_part.data)
        for element in list(types_root):
            if element.get("PartName", "").lstrip("/") in removed:
                types_root.remove(element)
        edited["[Content_Types].xml"] = etree.tostring(
            types_root, xml_declaration=True, encoding="UTF-8", standalone=True
        )
    result = _serialize_package(data, edited, removed=removed)
    if expected_after:
        result_texts = _review_container_texts(result, normalize=False)
        for locator, expected_text in expected_after.items():
            if result_texts.get(locator) != expected_text:
                raise ValueError("Проверка результата не подтвердила замену выбранного вхождения.")
    return result, all_entities, coverage


def _closest_paragraph(element: etree._Element) -> etree._Element | None:
    current = element.getparent()
    while current is not None:
        if current.tag == _PARAGRAPH_TAG:
            return current
        current = current.getparent()
    return None


def _rewrite_container(container: _Container, spans: list[tuple[int, int, str]]) -> None:
    """
    Rewrite text refs back-to-front so earlier offsets stay valid.

    `spans` are (start, end, replacement) over the concatenated container text.
    A span covering several refs emits the replacement once into the ref holding
    its start and removes only the covered slices from continuation refs.
    """
    for start, end, replacement in sorted(spans, reverse=True):
        bounds: list[tuple[int, int]] = []
        cursor = 0
        for ref in container.refs:
            length = len(ref.get())
            bounds.append((cursor, cursor + length))
            cursor += length
        for index, (ref_start, ref_end) in enumerate(bounds):
            if start >= ref_end or end <= ref_start:
                continue
            left = max(start, ref_start) - ref_start
            right = min(end, ref_end) - ref_start
            ref = container.refs[index]
            value = ref.get()
            if start >= ref_start and start < ref_end:
                ref.set(value[:left] + replacement + value[right:])
            else:
                ref.set(value[:left] + value[right:])


def transform_package(
    data: bytes,
    *,
    mode: str,
    masker: Any = None,  # noqa: ANN401
    keys: Any = None,  # noqa: ANN401
    placeholders: Any = None,  # noqa: ANN401
) -> tuple[bytes, list[Any], list[str], CoverageReport]:
    """
    Mask or restore every supported text-bearing part.

    Other ZIP entries are copied byte-for-byte. Raises `OoxmlPackageError` for
    unsafe/uninspectable content.
    """
    parts, coverage = build_inventory(data)
    if coverage.rejected_parts:
        msg = "Документ содержит неподдерживаемое вложенное содержимое, которое нельзя безопасно обработать."
        raise OoxmlPackageError(msg)

    with zipfile.ZipFile(io.BytesIO(data)) as source:
        infos = {info.filename: info for info in source.infolist() if not info.is_dir()}
        edited: dict[str, bytes] = {}
        all_entities: list[Any] = []
        used_placeholders: set[str] = set()

        for part in parts:
            if not part.is_xml or part.category in ("content_types", "media", "embedded_object", "other_binary"):
                continue
            root = _secure_parse(part.data)
            containers = _containers(root, part.name, part.category)
            if not containers:
                continue
            modified = False
            for container in containers:
                # Authors are masked separately as complete, field-bound properties.
                if (
                    mode == "mask"
                    and part.name == "docProps/core.xml"
                    and any(
                        ref.element.tag in {f"{{{DC}}}creator", f"{{{CP}}}lastModifiedBy"} for ref in container.refs
                    )
                ):
                    continue
                text = container.text()
                if not text.strip():
                    continue
                local: list[tuple[int, int, str]] = []
                if mode == "mask":
                    for item in masker.detect(text, prefilter=True):
                        marker = keys.placeholder(item.label, item.text)
                        local.append((item.start, item.end, marker))
                        all_entities.append(
                            {
                                "label": item.label,
                                "text": item.text,
                                "start": item.start,
                                "end": item.end,
                                "score": item.score,
                            }
                        )
                else:
                    for placeholder, value in placeholders.items():
                        cursor = 0
                        while True:
                            found = text.find(placeholder, cursor)
                            if found < 0:
                                break
                            local.append((found, found + len(placeholder), value))
                            used_placeholders.add(placeholder)
                            cursor = found + len(placeholder)
                if local:
                    _rewrite_container(container, local)
                    modified = True
            if modified:
                edited[part.name] = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
                coverage.processed_parts.append(part.category)
                coverage.processed.append(ProcessedPart(part.name, part.category, len(containers)))

        unused = (
            [value for placeholder, value in placeholders.items() if placeholder not in used_placeholders]
            if mode == "unmask"
            else []
        )

        out = io.BytesIO()
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
            for name in sorted(infos):
                info = infos[name]
                payload = edited.get(name, source.read(name))
                # Preserve the original ZipInfo (timestamps, external attrs,
                # compression type) so unchanged entries stay semantically equal.
                clone = zipfile.ZipInfo(name, date_time=info.date_time)
                clone.compress_type = info.compress_type
                clone.external_attr = info.external_attr
                clone.internal_attr = info.internal_attr
                clone.create_system = info.create_system
                target.writestr(clone, payload)
        return out.getvalue(), all_entities, unused, coverage
