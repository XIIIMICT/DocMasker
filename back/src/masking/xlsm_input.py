"""Bounded OOXML classification and a conservative macro-free XLSM import."""

from __future__ import annotations

import posixpath
import re
import zipfile
from io import BytesIO
from typing import Literal
from xml.etree import ElementTree as ET

from defusedxml import ElementTree as SafeXML
from defusedxml.common import DefusedXmlException

_CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
_OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"
_CT = "[Content_Types].xml"
_WB = "xl/workbook.xml"
_WB_RELS = "xl/_rels/workbook.xml.rels"
_VBA = "xl/vbaProject.bin"
_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
_XLSM = "application/vnd.ms-excel.sheet.macroEnabled.main+xml"
_VBA_REL = "http://schemas.microsoft.com/office/2006/relationships/vbaProject"
_VBA_CT = "application/vnd.ms-office.vbaProject"
MAX_REVIEW_CELLS = 10_000
MAX_PROPOSAL_TEXT = 3_000_000
_MAX_ENTRIES = 10_000
_MAX_METADATA_BYTES = 2 * 1024 * 1024
_MAX_EXPANDED_BYTES = 128 * 1024 * 1024
_MAX_PART_BYTES = 32 * 1024 * 1024
_SAFE_RELATIONS = {
    _OFFICE_REL + name
    for name in (
        "officeDocument",
        "extended-properties",
        "worksheet",
        "styles",
        "sharedStrings",
        "theme",
        "table",
        "calcChain",
    )
} | {"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties"}
_SAFE_PART = re.compile(
    r"(?:\[Content_Types\]\.xml|_rels/\.rels|docProps/(?:app|core)\.xml|"
    r"xl/(?:workbook|styles|sharedStrings|calcChain)\.xml|xl/_rels/workbook\.xml\.rels|"
    r"xl/worksheets/(?:sheet[0-9]+\.xml|_rels/sheet[0-9]+\.xml\.rels)|"
    r"xl/(?:theme/theme|tables/table)[0-9]+\.xml)"
)


class ExcelInputError(ValueError):
    """The package is invalid, exceeds a bound, or is outside the safe import subset."""


def _check_limits(archive: zipfile.ZipFile, max_bytes: int) -> set[str]:
    infos = archive.infolist()
    if not infos or len(infos) > _MAX_ENTRIES:
        raise ExcelInputError("Недопустимое количество частей книги Excel.")
    expanded_limit = min(max_bytes * 10, _MAX_EXPANDED_BYTES)
    if sum(info.file_size for info in infos) > expanded_limit:
        raise ExcelInputError("Книга Excel превышает лимит после распаковки.")
    folded: set[str] = set()
    for info in infos:
        path = info.filename
        if (
            not path
            or path != info.orig_filename
            or info.is_dir()
            or info.file_size > _MAX_PART_BYTES
            or path.startswith("/")
            or any(part in {"", ".", ".."} for part in path.rstrip("/").split("/"))
            or "\\" in path
            or ":" in path
            or any(ord(char) < 32 or ord(char) == 127 for char in path)
            or path.casefold() in folded
            or (info.external_attr >> 16) & 0o170000 == 0o120000
            or info.flag_bits & 1
            or info.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}
            or (info.file_size > 64 * 1024 and info.file_size > 1000 * max(1, info.compress_size))
        ):
            raise ExcelInputError("Архив книги Excel отклонён как небезопасный.")
        folded.add(path.casefold())
    names = {info.filename for info in infos if not info.is_dir()}
    if not {_CT, _WB, _WB_RELS, "_rels/.rels"}.issubset(names):
        raise ExcelInputError("Ожидается книга Excel OOXML в формате XLSX или XLSM.")
    return names


def _read_xml(archive: zipfile.ZipFile, name: str, root_tag: str) -> ET.Element:
    if archive.getinfo(name).file_size > _MAX_METADATA_BYTES:
        raise ExcelInputError("Служебная часть книги Excel слишком большая.")
    root = SafeXML.fromstring(archive.read(name), forbid_dtd=True)
    if root.tag != root_tag:
        raise ExcelInputError("Не удалось проверить структуру книги Excel.")
    return root


def _types(archive: zipfile.ZipFile) -> tuple[ET.Element, ET.Element]:
    types = _read_xml(archive, _CT, f"{{{_CT_NS}}}Types")
    book = [item for item in types if item.tag == f"{{{_CT_NS}}}Override" and item.get("PartName") == f"/{_WB}"]
    identities = [(item.tag, (item.get("PartName") or item.get("Extension") or "").casefold()) for item in types]
    if len(set(identities)) != len(identities) or any(
        tag not in {f"{{{_CT_NS}}}Default", f"{{{_CT_NS}}}Override"} or not value for tag, value in identities
    ):
        raise ExcelInputError("Тип содержимого книги Excel не поддерживается.")
    if len(book) == 1 and book[0].get("ContentType") in {_XLSX, _XLSM}:
        return types, book[0]
    if not book:
        defaults = [
            item
            for item in types
            if item.tag == f"{{{_CT_NS}}}Default" and item.get("Extension", "").casefold() == "xml"
        ]
        if len(defaults) == 1 and defaults[0].get("ContentType") == _XLSX:
            return types, defaults[0]
    raise ExcelInputError("Тип содержимого книги Excel не поддерживается.")


def _relations(archive: zipfile.ZipFile, names: set[str]) -> dict[str, ET.Element]:
    return {
        name: _read_xml(archive, name, f"{{{_REL_NS}}}Relationships")
        for name in sorted(names)
        if name.endswith(".rels")
    }


def _is_active_marker(value: str) -> bool:
    folded = value.casefold()
    return any(marker in folded for marker in ("vba", "macrosheet", "macroenabled", "activex", "oleobject"))


def _classify(archive: zipfile.ZipFile, names: set[str]) -> Literal["xlsx", "xlsm"]:
    types, book = _types(archive)
    if book.get("ContentType") == _XLSM:
        return "xlsm"
    if (
        any(_is_active_marker(name) for name in names)
        or any(_is_active_marker(item.get("ContentType", "")) for item in types)
        or any(
            _is_active_marker(item.get("Type", "")) or _is_active_marker(item.get("Target", ""))
            for root in _relations(archive, names).values()
            for item in root
        )
    ):
        raise ExcelInputError("Книга XLSX содержит активные компоненты и отклонена.")
    return "xlsx"


def _checked_zip(source: bytes, max_bytes: int) -> zipfile.ZipFile:
    if not source or len(source) > max_bytes:
        raise ExcelInputError("Размер книги Excel превышает ограничение или файл пуст.")
    # ZipFile accepts leading and trailing data. Keep only a complete ZIP
    # envelope, allowing a declared comment that will be dropped on export.
    end = source.rfind(b"PK\x05\x06", max(0, len(source) - 65557))
    if (
        not source.startswith(b"PK\x03\x04")
        or end < 0
        or end + 22 + int.from_bytes(source[end + 20 : end + 22], "little") != len(source)
    ):
        raise ExcelInputError("Не удалось проверить пакет книги Excel.")
    return zipfile.ZipFile(BytesIO(source))


_ERRORS = (OSError, RuntimeError, NotImplementedError, KeyError, zipfile.BadZipFile, ET.ParseError, DefusedXmlException)


def classify_excel_package(source: bytes, max_bytes: int) -> Literal["xlsx", "xlsm"]:
    """Identify a bounded OOXML workbook from content, not filename or MIME."""
    try:
        with _checked_zip(source, max_bytes) as archive:
            return _classify(archive, _check_limits(archive, max_bytes))
    except _ERRORS as error:
        raise ExcelInputError("Не удалось проверить пакет книги Excel.") from error


def _known_internal_target(relationship_part: str, target: str, names: set[str]) -> bool:
    if re.fullmatch(r"[a-zA-Z0-9._/-]+", target) is None or target.startswith("//"):
        return False
    if target.startswith("/"):
        resolved = posixpath.normpath(target[1:])
    else:
        directory = (
            "" if relationship_part == "_rels/.rels" else posixpath.dirname(posixpath.dirname(relationship_part))
        )
        resolved = posixpath.normpath(posixpath.join(directory, target))
    return resolved in names


def _remove_vba(relations: dict[str, ET.Element], names: set[str]) -> bytes | None:
    modified = None
    vba_count = 0
    for name, root in relations.items():
        seen: set[str] = set()
        for item in list(root):
            target = item.get("Target", "")
            identity = item.get("Id", "")
            kind = item.get("Type", "")
            mode = item.get("TargetMode", "Internal")
            if (
                item.tag != f"{{{_REL_NS}}}Relationship"
                or not identity
                or identity in seen
                or not target
                or mode != "Internal"
            ):
                raise ExcelInputError("Книга XLSM содержит неподдерживаемые связи.")
            seen.add(identity)
            if kind == _VBA_REL and name == _WB_RELS and target in {"vbaProject.bin", f"/{_VBA}"} and _VBA in names:
                vba_count += 1
                root.remove(item)
            elif (
                kind not in _SAFE_RELATIONS
                or _is_active_marker(target)
                or not _known_internal_target(name, target, names)
            ):
                raise ExcelInputError("Книга XLSM содержит неподдерживаемую связь.")
        if name == _WB_RELS and vba_count:
            modified = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    if vba_count != int(_VBA in names):
        raise ExcelInputError("Компонент VBA книги XLSM не удалось безопасно отделить.")
    return modified


def _normalize_sheet_types(types: ET.Element, book: ET.Element, *, has_vba: bool) -> bytes:
    book.set("ContentType", _XLSX)
    vba_count = 0
    for item in list(types):
        mime = item.get("ContentType", "")
        if mime == _VBA_CT and (
            (item.tag == f"{{{_CT_NS}}}Default" and item.get("Extension", "").casefold() == "bin")
            or (item.tag == f"{{{_CT_NS}}}Override" and item.get("PartName") == f"/{_VBA}")
        ):
            types.remove(item)
            vba_count += 1
        elif _is_active_marker(mime) or _is_active_marker(item.get("PartName", "")):
            raise ExcelInputError("Книга XLSM содержит неподдерживаемый тип активных данных.")
    if vba_count != int(has_vba):
        raise ExcelInputError("В книге XLSM не согласовано описание компонента VBA.")
    return ET.tostring(types, encoding="utf-8", xml_declaration=True)


def validate_simple_xlsx(source: bytes, max_bytes: int) -> None:
    """Apply the Office import allowlist directly to a macro-free workbook."""
    try:
        with _checked_zip(source, max_bytes) as archive:
            names = _check_limits(archive, max_bytes)
            if _classify(archive, names) != "xlsx":
                raise ExcelInputError("Ожидается книга формата XLSX без макросов.")
            if any(not _SAFE_PART.fullmatch(name) for name in names):
                raise ExcelInputError("Книга XLSX содержит неподдерживаемые части.")
            relations = _relations(archive, names)
            _remove_vba(relations, names)
            main = [
                item.get("Target")
                for item in relations["_rels/.rels"]
                if item.get("Type") == _OFFICE_REL + "officeDocument"
            ]
            if main not in ([_WB], ["/" + _WB]):
                raise ExcelInputError("Невозможно однозначно определить книгу Excel.")
    except _ERRORS as error:
        raise ExcelInputError("Не удалось проверить пакет книги Excel.") from error


def normalize_xlsm_to_xlsx(source: bytes, max_bytes: int) -> bytes:
    """Import simple XLSM as XLSX, discarding opaque macro bytes without parsing them."""
    try:
        with _checked_zip(source, max_bytes) as archive:
            names = _check_limits(archive, max_bytes)
            types, book = _types(archive)
            if book.get("ContentType") != _XLSM:
                raise ExcelInputError("Ожидается исходная книга формата XLSM.")
            if any(name != _VBA and not _SAFE_PART.fullmatch(name) for name in names):
                raise ExcelInputError("Книга XLSM содержит части, которые безопасный импорт пока не поддерживает.")
            workbook_rels = _remove_vba(_relations(archive, names), names)
            new_types = _normalize_sheet_types(types, book, has_vba=_VBA in names)
            output = BytesIO()
            with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as result:
                for name in sorted(names - {_VBA}):
                    if name == _CT:
                        content = new_types
                    elif name == _WB_RELS and workbook_rels is not None:
                        content = workbook_rels
                    else:
                        content = archive.read(name)
                    entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                    entry.compress_type = zipfile.ZIP_DEFLATED
                    result.writestr(entry, content)
        normalized = output.getvalue()
        if classify_excel_package(normalized, max_bytes) != "xlsx":
            raise ExcelInputError("Не удалось подтвердить, что результат не содержит макросы.")
    except _ERRORS as error:
        raise ExcelInputError("Не удалось выполнить безопасный импорт книги Excel.") from error
    else:
        return normalized
