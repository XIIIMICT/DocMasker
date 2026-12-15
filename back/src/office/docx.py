"""Strict DOCX review adapter shared with the existing masking engine."""

from __future__ import annotations

import hashlib
import io
import json
import zipfile
from typing import Any
from urllib.parse import unquote

from src.masking.docx_service import apply_docx_review_in_memory, review_docx_in_memory
from src.masking.docx_validation import upload_limits, validate_docx_package
from src.masking.ooxml.package import _containers, _secure_parse, build_inventory, etree
from src.masking.review_types import analysis_context, selected_types
from src.office.docx_custom_xml import strip_unbound_custom_xml
from src.office.docx_pagination import pagination_markers
from src.office.errors import OfficeContentError
from src.office.package import sanitize_envelope
from src.office.version import engine_version


def normalize_docx(source: bytes, *, strip_unbound_xml: bool = False) -> bytes:
    """Prepare one immutable review copy, with Custom XML cleanup only for native DOCX."""
    validate_docx_package(source, upload_limits())
    if strip_unbound_xml:
        source = strip_unbound_custom_xml(source)
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        names = set(archive.namelist())
        thumbnails = {n for n in names if n.startswith("docProps/thumbnail.")}
        if not thumbnails:
            return source
        edited: dict[str, bytes] = {}
        for name in sorted(n for n in names if n.endswith(".rels")):
            root = _secure_parse(archive.read(name))
            changed = False
            for item in list(root):
                target = (item.get("Target") or "").lstrip("/")
                if target not in thumbnails:
                    continue
                if name != "_rels/.rels" or not (item.get("Type") or "").endswith("/metadata/thumbnail"):
                    reject("unsupported_content")
                root.remove(item)
                changed = True
            if changed:
                edited[name] = etree.tostring(root, encoding="UTF-8", xml_declaration=True)
        content_types = _secure_parse(archive.read("[Content_Types].xml"))
        for item in list(content_types):
            if (item.get("PartName") or "").lstrip("/") in thumbnails:
                content_types.remove(item)
        edited["[Content_Types].xml"] = etree.tostring(content_types, encoding="UTF-8", xml_declaration=True)
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as result:
            for name in sorted(names - thumbnails):
                result.writestr(name, edited.get(name, archive.read(name)))
        return output.getvalue()


def reject(code: str) -> None:
    raise OfficeContentError(code)


def _check_elements(root: etree._Element, category: str, allow_page_fields: bool) -> None:
    allowed = pagination_markers(root) if allow_page_fields and category == "headers_footers" else set()
    for element in root.iter():
        name = element.tag.rsplit("}", 1)[-1] if isinstance(element.tag, str) else ""
        if name in {"altChunk", "object", "pict", "drawing"}:
            reject("unsupported_content")
        if allow_page_fields:
            if (
                name in {"fldChar", "fldSimple", "instrText", "delInstrText", "fldData", "ffData"}
                and element not in allowed
            ):
                reject("unsupported_word_field")
        elif name in {"fldSimple", "instrText"}:
            reject("unsupported_content")
        if name == "Relationship" and element.get("TargetMode") == "External":
            reject("external_relationship")


def strict_inventory(source: bytes, *, allow_page_fields: bool = False) -> list[dict[str, Any]]:
    validate_docx_package(source, upload_limits())
    parts, coverage = build_inventory(source)
    if coverage.rejected_parts or coverage.unprocessed_text_parts:
        reject("unsupported_content")
    result: list[dict[str, Any]] = []
    for part in parts:
        if part.name.startswith("customXml/"):
            reject("docx_custom_xml")
        if not part.is_xml or part.name.startswith("docProps/custom"):
            reject("unsupported_content")
        root = _secure_parse(part.data)
        _check_elements(root, part.category, allow_page_fields)
        for index, container in enumerate(_containers(root, part.name, part.category, review_mode=True)):
            text = container.text()
            if text.strip():
                result.append(
                    {
                        "part": part.name,
                        "category": part.category,
                        "container_index": index,
                        "paragraph_index": container.paragraph_index,
                        "text": text,
                    }
                )
    return result


def review(source: bytes, labels: list[str], *, allow_page_fields: bool = False) -> dict[str, Any]:
    blocks = strict_inventory(source, allow_page_fields=allow_page_fields)
    chosen = selected_types("docx", labels)
    proposals, _coverage = review_docx_in_memory(source, selected_types=chosen, include_amounts="amount" in chosen)
    # Every proposal must have an independently visible source container.
    visible = {(b["part"], b["container_index"], b["text"]) for b in blocks}
    if any((p["part"], p["container_index"], p["container_text"]) not in visible for p in proposals):
        reject("unreviewable_content")
    return {
        "proposals": proposals,
        "blocks": blocks,
        "analysis": analysis_context(source, "docx", chosen),
        "engine": engine_version(),
        "converter": "docx-safe-v1",
    }


def verify_no_accepted_values(
    result: bytes, accepted: list[dict[str, Any]], *, allow_page_fields: bool = False
) -> None:
    values = {str(item["text"]) for item in accepted if item.get("text")}
    parts, coverage = build_inventory(result)
    if coverage.rejected_parts:
        reject("unsupported_content")
    for part in parts:
        if part.name.startswith("customXml/"):
            reject("docx_custom_xml")
        if not part.is_xml:
            reject("unsupported_content")
        root = _secure_parse(part.data)
        if allow_page_fields:
            _check_elements(root, part.category, allow_page_fields=True)
        texts = [container.text() for container in _containers(root, part.name, part.category)]
        # Include standalone property/relationship/attribute values as separate
        # strings; do not concatenate different fields into invented text.
        texts.extend(element.text or "" for element in root.iter())
        texts.extend(unquote(value) for element in root.iter() for value in element.attrib.values())
        if any(value in text for value in values for text in texts):
            reject("accepted_value_remains")


def core_values(source: bytes) -> list[dict[str, str]]:
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        if "docProps/core.xml" not in archive.namelist():
            return []
        root = _secure_parse(archive.read("docProps/core.xml"))
        tags = {
            "{http://purl.org/dc/elements/1.1/}creator",
            "{http://schemas.openxmlformats.org/package/2006/metadata/core-properties}lastModifiedBy",
        }
        return [
            {"text": element.text} for element in root if element.tag in tags and element.text and element.text.strip()
        ]


def confirm(
    source: bytes,
    decisions: list[dict[str, Any]],
    labels: list[str],
    *,
    allow_no_matches: bool,
    converter: str = "docx-safe-v1",
    allow_page_fields: bool = False,
) -> tuple[bytes, str, dict[str, Any]]:
    current = review(source, labels, allow_page_fields=allow_page_fields)
    current["converter"] = converter
    known = {item["id"] for item in current["proposals"]}
    statuses = {item.get("id"): item.get("accepted") for item in decisions}
    if (
        len(statuses) != len(decisions)
        or any(type(status) is not bool for status in statuses.values())
        or not known.issubset(statuses)
    ):
        reject("pending_decisions")
    if not known and not allow_no_matches:
        reject("no_matches_confirmation_required")
    chosen = selected_types("docx", labels)
    result, entities, keys, _coverage = apply_docx_review_in_memory(
        source, decisions, selected_types=chosen, analysis_id=current["analysis"]["id"]
    )
    private_values = [*entities, *core_values(source)]
    verify_no_accepted_values(result, private_values, allow_page_fields=allow_page_fields)
    result = sanitize_envelope(result, private_values)
    binding = {
        "source_sha256": hashlib.sha256(source).hexdigest(),
        "decisions_sha256": hashlib.sha256(
            json.dumps(decisions, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
        ).hexdigest(),
        "result_sha256": hashlib.sha256(result).hexdigest(),
        "engine": current["engine"],
        "converter": current["converter"],
    }
    return result, keys.to_yaml(), binding


def scan_docx_for_external_links(source: bytes) -> tuple[dict[str, str], ...]:
    """Return finite redacted descriptors; never URLs or attacker-chosen part names."""
    validate_docx_package(source, upload_limits())
    found = []
    rel_ns = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        for name in archive.namelist():
            if not name.endswith((".xml", ".rels")):
                continue
            root = _secure_parse(archive.read(name))
            for item in root.iter():
                if (item.get("TargetMode") or "").lower() == "external":
                    found.append({"part_kind": "relationships", "attribute": "TargetMode"})
                if item.get(f"{{{rel_ns}}}link") is not None:
                    found.append({"part_kind": "document_xml", "attribute": "relationship_link"})
                if len(found) > 20:
                    reject("external_relationship")
    return tuple(found)
