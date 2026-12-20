"""Strict review of a normalized Word copy, using the existing dev OOXML inventory."""

from __future__ import annotations

import hashlib
import io
import json
import re
import zipfile
import zlib
from collections import defaultdict
from functools import wraps
from itertools import pairwise
from typing import TYPE_CHECKING, Any, NoReturn
from urllib.parse import unquote

from src.masking.docx_validation import upload_limits, validate_docx_package
from src.masking.mapping import MaskKeys, marker_tokens
from src.masking.ooxml.inventory import (
    _COPY_SAFE_PARTS,
    CT,
    PR,
    R,
    W,
    _local,
    _resolve,
    _secure_parse,
    build_inventory,
    etree,
)
from src.masking.ooxml.review import paragraphs, strip_review_history
from src.masking.review_ranges import source_grapheme_boundaries, validate_source_range
from src.masking.review_types import analysis_context, scoped_masker, selected_types
from src.masking.rule_based import get_masker
from src.office.docx_custom_xml import strip_unbound_custom_xml
from src.office.docx_pagination import pagination_markers
from src.office.errors import OfficeContentError
from src.office.package import sanitize_envelope
from src.office.version import engine_version

if TYPE_CHECKING:
    from collections.abc import Callable

# Match the worker's analysis artifact cap and the maximum saved decision count.
_MAX_REVIEW_BYTES = 40 * 1024 * 1024
_MAX_PROPOSALS = 10_000
_WORD_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
_MAIN = "word/document.xml"
_TYPES = "[Content_Types].xml"
_PROPERTIES = {"docProps/core.xml", "docProps/app.xml"}
_COMMENTS = re.compile(r"word/(?:comments(?:Extended|Extensible|Ids)?|people)\.xml")
_STORIES = {"main_document", "footnotes", "endnotes", "headers_footers"}
_STORY_ROOT = {
    "main_document": {"document"},
    "footnotes": {"footnotes"},
    "endnotes": {"endnotes"},
    "headers_footers": {"hdr", "ftr"},
}
_WORD_FIELDS = {"fldChar", "fldSimple", "instrText", "delInstrText", "fldData", "ffData"}
_BLOCKED = {
    "altChunk",
    "object",
    "pict",
    "drawing",
    "control",
    "OLEObject",
    "movie",
    "dataBinding",
    "attachedTemplate",
    "subDoc",
    "mailMerge",
    "docVars",
    "customXml",
    "saveThroughXslt",
    "contentPart",
    "txbxContent",
    "AlternateContent",
    "sym",
}
_MANUAL_ID = re.compile(r"manual-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
_REL_SUFFIXES = {
    "officeDocument",
    "styles",
    "stylesWithEffects",
    "numbering",
    "settings",
    "webSettings",
    "fontTable",
    "theme",
    "header",
    "footer",
    "footnotes",
    "endnotes",
    "comments",
    "commentsExtended",
    "commentsExtensible",
    "commentsIds",
    "people",
    "extended-properties",
    "metadata/core-properties",
}
_ALLOWED_RELS = {
    *(f"{R}/{kind}" for kind in _REL_SUFFIXES),
    f"{PR}/metadata/core-properties",
    "http://schemas.microsoft.com/office/2007/relationships/stylesWithEffects",
    "http://schemas.microsoft.com/office/2011/relationships/commentsExtended",
    "http://schemas.microsoft.com/office/2011/relationships/people",
    "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds",
    "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible",
}


def reject(code: str) -> NoReturn:
    raise OfficeContentError(code)


def _safe[**P, T](fn: Callable[P, T]) -> Callable[P, T]:
    """Never expose arbitrary part paths or parser messages to the job layer."""

    @wraps(fn)
    def checked(*args: P.args, **kwargs: P.kwargs) -> T:
        try:
            return fn(*args, **kwargs)
        except OfficeContentError:
            raise
        except ValueError, KeyError, TypeError, zipfile.BadZipFile, zlib.error, NotImplementedError, OSError:
            code = "unsupported_content"
            raise OfficeContentError(code) from None

    return checked


def _validate_word(source: bytes) -> None:
    validate_docx_package(source, upload_limits())
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        names = archive.namelist()
        if len({name.casefold() for name in names}) != len(names):
            reject("unsupported_content")
        types = _secure_parse(archive.read(_TYPES))
        if types.tag != f"{{{CT}}}Types":
            reject("unsupported_content")
        main = [item.get("ContentType") for item in types if item.get("PartName") == f"/{_MAIN}"]
        if main != [_WORD_MIME]:
            reject("unsupported_content")
        for item in types:
            mime = item.get("ContentType", "").casefold()
            if any(value in mime for value in ("macroenabled", "vba", "activex", "oleobject", "spreadsheetml")):
                reject("unsupported_content")
        root = _secure_parse(archive.read(_MAIN))
        if root.tag != f"{{{W}}}document" or len(root.findall(f"{{{W}}}body")) != 1:
            reject("unsupported_content")
        links = _secure_parse(archive.read("_rels/.rels"))
        if [item.get("Target", "").lstrip("/") for item in links if item.get("Type") == f"{R}/officeDocument"] != [
            _MAIN
        ]:
            reject("unsupported_content")


@_safe
def normalize_docx(source: bytes, *, strip_unbound_xml: bool = True) -> bytes:
    """Prepare one immutable review copy, with Custom XML cleanup only for native DOCX."""
    _validate_word(source)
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
                result.writestr(name, edited[name] if name in edited else archive.read(name))
        return output.getvalue()


def _check_relationships(name: str, root: etree._Element, names: set[str]) -> None:
    if root.tag != f"{{{PR}}}Relationships":
        reject("unsupported_content")
    directory, _, leaf = name.rpartition("_rels/")
    owner = "" if name == "_rels/.rels" else directory + leaf.removesuffix(".rels")
    if owner and owner not in names:
        reject("unsupported_content")
    identifiers = set()
    for item in root:
        target = item.get("Target", "")
        kind = item.get("Type")
        if (
            item.get("TargetMode", "Internal") != "Internal"
            or any(c in target for c in "\\%:?#")
            or target.startswith("//")
        ):
            reject("external_relationship")
        if (
            item.tag != f"{{{PR}}}Relationship"
            or not item.get("Id")
            or item.get("Id") in identifiers
            or kind not in _ALLOWED_RELS
            or not target
            or target != target.strip()
            or _resolve(owner, target) not in names
        ):
            reject("unsupported_content")
        identifiers.add(item.get("Id"))


def _check_elements(root: etree._Element, category: str, allow_page_fields: bool) -> None:
    allowed = pagination_markers(root) if allow_page_fields and category == "headers_footers" else set()
    if root.getprevious() is not None or root.getnext() is not None:
        reject("unsupported_content")
    if category in _STORIES and root.tag not in {f"{{{W}}}{name}" for name in _STORY_ROOT[category]}:
        reject("unsupported_content")
    for item in root.iter():
        if not isinstance(item.tag, str):
            reject("unsupported_content")
        name = _local(item.tag)
        if name in _BLOCKED:
            reject("docx_custom_xml" if name == "dataBinding" else "unsupported_content")
        if name in _WORD_FIELDS and item not in allowed:
            reject("unsupported_word_field" if allow_page_fields else "unsupported_content")
        if item.get(f"{{{R}}}link") is not None:
            reject("external_relationship")
        if category == "copy" and item.tag in {f"{{{W}}}t", f"{{{W}}}delText"}:
            reject("unreviewable_content")
        if category in _STORIES:
            if (item.tail or "").strip():
                reject("unreviewable_content")
            if (item.text or "").strip() and item.tag not in {f"{{{W}}}t", f"{{{W}}}delText"} and item not in allowed:
                reject("unreviewable_content")
            if item.tag == f"{{{W}}}t" and (len(item) or next(item.iterancestors(f"{{{W}}}p"), None) is None):
                reject("unreviewable_content")


def _encoded_size(value: dict) -> int:
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def _inspect(
    source: bytes, *, allow_page_fields: bool, labels: tuple[str, ...] | None = None
) -> tuple[list[dict], list[dict]]:
    _validate_word(source)
    parts, coverage = build_inventory(source)
    if coverage.rejected_parts or coverage.unprocessed_text_parts:
        reject("unsupported_content")
    # Each proposal repeats its source paragraph. Count that UTF-8 payload
    # once per match before the worker attempts to serialize the whole review.
    remaining = _MAX_REVIEW_BYTES
    blocks: list[dict] = []
    proposals: list[dict] = []
    names = {part.name for part in parts}
    masker = scoped_masker(get_masker(), labels) if labels else None
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        for part in parts:
            if part.name.casefold().startswith("customxml/"):
                reject("docx_custom_xml")
            if not part.is_xml:
                reject("unsupported_content")
            root = _secure_parse(archive.read(part.name))
            _check_elements(root, part.category, allow_page_fields)
            if part.name.endswith(".rels"):
                _check_relationships(part.name, root, names)
            elif part.category in _STORIES:
                content = paragraphs(root, part.name, part.category, amounts=bool(labels and "amount" in labels))
                for index, paragraph in enumerate(content):
                    block = paragraph.block(index)
                    text = block["text"]
                    if not text.strip():
                        continue
                    remaining -= _encoded_size(block) + 1
                    if remaining < 0:
                        reject("unreviewable_content")
                    blocks.append(block)
                    if masker:
                        text_size = len(json.dumps(text, ensure_ascii=False).encode("utf-8")) - 2
                        for proposal in paragraph.propose(index, text, masker):
                            remaining -= text_size + _encoded_size({**proposal, "container_text": ""}) + 1
                            if remaining < 0 or len(proposals) >= _MAX_PROPOSALS:
                                reject("unreviewable_content")
                            proposals.append(proposal)
            elif part.name not in _COPY_SAFE_PARTS | _PROPERTIES | {_TYPES} and not _COMMENTS.fullmatch(part.name):
                reject("unsupported_content")
    return blocks, proposals


@_safe
def strict_inventory(source: bytes, *, allow_page_fields: bool = False) -> list[dict[str, Any]]:
    return _inspect(source, allow_page_fields=allow_page_fields)[0]


@_safe
def review(source: bytes, labels: list[str], *, allow_page_fields: bool = False) -> dict[str, Any]:
    chosen = selected_types("docx", labels)
    blocks, proposals = _inspect(source, allow_page_fields=allow_page_fields, labels=chosen)
    return {
        "proposals": proposals,
        "blocks": blocks,
        "analysis": analysis_context(source, "docx", chosen),
        "engine": engine_version(),
        "converter": "docx-safe-v1",
    }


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


@_safe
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


def _resolve_decisions(current: dict, decisions: list[dict], labels: list[str], allow_no_matches: bool) -> dict:
    proposals = {p["id"]: p for p in current["proposals"]}
    blocks = {(b["part"], b["container_index"]): b for b in current["blocks"]}
    seen = set()
    selected = defaultdict(list)
    for decision in decisions:
        if not isinstance(decision, dict):
            reject("pending_decisions")
        identifier = decision.get("id")
        if not isinstance(identifier, str) or identifier in seen or type(decision.get("accepted")) is not bool:
            reject("pending_decisions")
        seen.add(identifier)
        if identifier in proposals:
            # Browser decisions can carry the full display card. Never use
            # browser-supplied offsets, subranges or text as rewrite authority.
            item = proposals[identifier]
            if decision.get("review_kind", "automatic") != "automatic" or any(
                key in decision and decision[key] != item[key]
                for key in ("part", "container_index", "start", "end", "label", "text", "mask_ranges", "container_text")
            ):
                reject("invalid_decisions")
        else:
            if (
                not _MANUAL_ID.fullmatch(identifier)
                or decision.get("review_kind") != "manual"
                or decision.get("label") not in labels
                or decision.get("mask_ranges")
                or not isinstance(decision.get("part"), str)
                or type(decision.get("container_index")) is not int
            ):
                reject("invalid_decisions")
            block = blocks.get((decision["part"], decision["container_index"]))
            start, end = decision.get("start"), decision.get("end")
            if (
                block is None
                or type(start) is not int
                or type(end) is not int
                or not 0 <= start < end <= len(block["text"])
                or decision.get("text") != block["text"][start:end]
                or not decision["text"].strip()
            ):
                reject("invalid_decisions")
            item = {**decision, "mask_ranges": [{"start": start, "end": end}]}
        if decision["accepted"]:
            selected[item["part"], item["container_index"]].append(item)
    if not proposals.keys() <= seen:
        reject("pending_decisions")
    if not proposals and allow_no_matches is not True:
        reject("no_matches_confirmation_required")
    return selected


def _spans(text: str, items: list[dict], keys: MaskKeys) -> list[tuple[int, int, str]]:
    items.sort(key=lambda item: item["start"])
    if any(left["end"] > right["start"] for left, right in pairwise(items)):
        reject("overlapping_masks")
    boundaries = source_grapheme_boundaries(text)
    spans = []
    for item in items:
        start, end = item["start"], item["end"]
        try:
            validate_source_range(text, start, end, boundaries=boundaries)
            for span in item["mask_ranges"]:
                left, right = span["start"], span["end"]
                validate_source_range(text, left, right, boundaries=boundaries)
                if not start <= left < right <= end or (spans and spans[-1][1] > left):
                    reject("invalid_decisions")
                spans.append((left, right, keys.placeholder(item["label"], text[left:right])))
        except OfficeContentError:
            raise
        except ValueError:
            code = "invalid_decisions"
            raise OfficeContentError(code) from None
    return spans


def _rewrite(source: bytes, selection: dict, keys: MaskKeys) -> tuple[bytes, dict]:
    parts, _ = build_inventory(source)
    expected: dict[tuple[str, int], str] = {}
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source)) as archive, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as result:
        for part in parts:
            name = part.name
            if _COMMENTS.fullmatch(name) or _COMMENTS.fullmatch(name.replace("/_rels/", "/").removesuffix(".rels")):
                continue
            raw = archive.read(name)
            root = _secure_parse(raw)
            if part.category in _STORIES:
                for index, paragraph in enumerate(paragraphs(root, name, part.category)):
                    locator = (name, index)
                    spans = _spans(paragraph.text(), selection[locator], keys) if locator in selection else []
                    expected[locator] = paragraph.replace(spans) if spans else paragraph.text()
                strip_review_history(root)
            elif name in _PROPERTIES:
                # The original bytes live only in the authenticated recovery pair.
                root.clear()
            elif name.endswith(".rels") or name == _TYPES:
                for item in list(root):
                    path = (
                        item.get("PartName", "").lstrip("/")
                        if name == _TYPES
                        else _resolve(
                            name.rsplit("_rels/", 1)[0] + name.rsplit("/", 1)[-1].removesuffix(".rels"),
                            item.get("Target", ""),
                        )
                    )
                    if _COMMENTS.fullmatch(path):
                        root.remove(item)
            elif name in _COPY_SAFE_PARTS:
                if not any(
                    _local(item.tag).endswith("Change")
                    or _local(item.tag) in {"trackRevisions", "rsids"}
                    or any(_local(k) in {"author", "initials"} for k in item.attrib)
                    for item in root.iter()
                ):
                    result.writestr(name, raw)
                    continue
                strip_review_history(root)
            result.writestr(name, etree.tostring(root, encoding="UTF-8", xml_declaration=True, standalone=True))
    return out.getvalue(), expected


@_safe
def verify_no_accepted_values(
    result: bytes, accepted: list[dict[str, Any]], *, allow_page_fields: bool = False
) -> None:
    _verified_blocks(result, accepted, allow_page_fields=allow_page_fields)


def _verified_blocks(result: bytes, accepted: list[dict[str, Any]], *, allow_page_fields: bool) -> list[dict[str, Any]]:
    values = {item["text"] for item in accepted if item.get("text")}
    blocks = strict_inventory(result, allow_page_fields=allow_page_fields)
    if any(value in block["text"] for block in blocks for value in values):
        reject("accepted_value_remains")
    # Inspect unescaped attribute values and text nodes, including copied XML
    # such as styles. Separate scalars to avoid fabricating cross-field matches.
    with zipfile.ZipFile(io.BytesIO(result)) as archive:
        for name in archive.namelist():
            root = _secure_parse(archive.read(name))
            fields = []
            for item in root.iter():
                fields.extend((item.text or "", item.tail or ""))
                fields.extend(unquote(value) for value in item.attrib.values())
            content = "\x00".join(fields)
            if any(value in content for value in values):
                reject("accepted_value_remains")
    return blocks


@_safe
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
    selection = _resolve_decisions(current, decisions, labels, allow_no_matches)
    keys = MaskKeys()
    result, expected = _rewrite(source, selection, keys)
    tokens = {token for block in current["blocks"] for token in marker_tokens(block["text"])}
    if tokens.intersection(keys.placeholders()):
        reject("marker_collision")
    # Monetary proposals can contain numeric subranges (e.g. "67" kopeks)
    # identical to layout constants. Verify each replacement by locator above
    # and search XML for the complete accepted value, not its isolated digits.
    private = [{"text": item["text"]} for items in selection.values() for item in items] + core_values(source)
    result = sanitize_envelope(result, private)
    actual = _verified_blocks(result, private, allow_page_fields=allow_page_fields)
    if {(b["part"], b["container_index"]): b["text"] for b in actual} != {
        key: text for key, text in expected.items() if text.strip()
    }:
        reject("unreviewable_content")
    binding = {
        "source_sha256": hashlib.sha256(source).hexdigest(),
        "decisions_sha256": hashlib.sha256(
            json.dumps(decisions, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
        ).hexdigest(),
        "result_sha256": hashlib.sha256(result).hexdigest(),
        "engine": current["engine"],
        "converter": converter,
    }
    return result, keys.to_yaml(), binding
