"""Remove unbound Custom XML from the native Word review copy only."""

import io
import posixpath
import re
import zipfile
from urllib.parse import unquote

from src.masking.ooxml.inventory import _secure_parse, etree
from src.office.errors import OfficeContentError

_REL = "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship"
_OVERRIDE = "{http://schemas.openxmlformats.org/package/2006/content-types}Override"
_WORD_RELS = "word/_rels/document.xml.rels"
_REL_TYPES = frozenset(
    f"{namespace}/{suffix}"
    for namespace in (
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "http://purl.oclc.org/ooxml/officeDocument/relationships",
    )
    for suffix in ("customXml", "customXmlProps")
)
_CUSTOM_PART = re.compile(r"customXml/(?:item(?:Props)?[0-9]+\.xml|_rels/item[0-9]+\.xml\.rels)")
_DATA_PART = re.compile(r"customXml/item[0-9]+\.xml")
_PROPS_PART = re.compile(r"customXml/itemProps[0-9]+\.xml")


def _refuse() -> None:
    code = "docx_custom_xml"
    raise OfficeContentError(code)


def _is_custom(path: str) -> bool:
    return path.casefold().split("/", 1)[0] == "customxml"


def _resolve(directory: str, target: str) -> str:
    uri = unquote(target.strip()).replace("\\", "/")
    return posixpath.normpath(posixpath.join(f"/{directory}", uri)).lstrip("/")


def _remove_relationships(name: str, root: etree._Element, removed: set[str]) -> set[str]:
    directory = name.rsplit("_rels/", 1)[0].rstrip("/")
    ids: set[str] = set()
    for element in list(root):
        target = element.get("Target", "")
        kind = element.get("Type", "")
        resolved = _resolve(directory, target)
        if not (_is_custom(resolved) or kind in _REL_TYPES or name in removed):
            continue
        if (
            element.tag != _REL
            or kind not in _REL_TYPES
            or element.get("TargetMode", "Internal") != "Internal"
            or target != target.strip()
            or any(char in target for char in "\\%:?#")
            or target.startswith("//")
            or resolved not in removed
        ):
            _refuse()
        if name in removed:
            owner = f"{directory}/{name.rsplit('/', 1)[-1].removesuffix('.rels')}"
            if owner not in removed or not kind.endswith("/customXmlProps") or not _PROPS_PART.fullmatch(resolved):
                _refuse()
            continue
        identifier = element.get("Id", "")
        if (
            name != _WORD_RELS
            or not kind.endswith("/customXml")
            or not _DATA_PART.fullmatch(resolved)
            or not identifier
            or identifier in ids
        ):
            _refuse()
        ids.add(identifier)
        root.remove(element)
    if any(element.get("Id") in ids for element in root):
        _refuse()
    return ids


def _remove_overrides(root: etree._Element, removed: set[str]) -> None:
    for element in list(root):
        path = _resolve("", element.get("PartName", ""))
        is_props = element.get("ContentType", "").casefold().endswith(".customxmlproperties+xml")
        if not (_is_custom(path) or is_props):
            continue
        if element.tag != _OVERRIDE or path not in removed or (is_props and not _PROPS_PART.fullmatch(path)):
            _refuse()
        root.remove(element)


def strip_unbound_custom_xml(source: bytes) -> bytes:
    """Keep cached Word content intact, rejecting dependencies on the private store."""
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        names = archive.namelist()
        removed = {name for name in names if _is_custom(_resolve("", name))}
        if any(
            not _CUSTOM_PART.fullmatch(name) and name not in {"customXml/", "customXml/_rels/"} for name in removed
        ) or (removed and len(names) != len({name.casefold() for name in names})):
            _refuse()

        edits: dict[str, etree._Element] = {}
        removed_ids: set[str] = set()
        for name in names:
            if name.endswith(".rels"):
                root = _secure_parse(archive.read(name))
                ids = _remove_relationships(name, root, removed)
                if ids:
                    removed_ids.update(ids)
                    edits[name] = root
        types = _secure_parse(archive.read("[Content_Types].xml"))
        _remove_overrides(types, removed)
        if not removed:
            return source

        for name in names:
            if not name.endswith(".xml"):
                continue
            root = _secure_parse(archive.read(name))
            if name in removed:
                continue
            if any(
                isinstance(node.tag, str) and node.tag.rsplit("}", 1)[-1] == "dataBinding" for node in root.iter()
            ) or (
                name == "word/document.xml"
                and any(value in removed_ids for node in root.iter() for value in node.attrib.values())
            ):
                _refuse()

        edits["[Content_Types].xml"] = types
        result = io.BytesIO()
        with zipfile.ZipFile(result, "w", compression=zipfile.ZIP_DEFLATED) as output:
            for name in names:
                if name in removed:
                    continue
                data = (
                    etree.tostring(edits[name], encoding="UTF-8", xml_declaration=True)
                    if name in edits
                    else archive.read(name)
                )
                output.writestr(name, data)
        return result.getvalue()
