"""
Field-bound reversible author metadata, separate from detector decisions.

The small recovery record is carried only by the separate YAML. ZIP comments
contain an opaque integrity marker; original values never enter the masked ZIP.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import re
import secrets
import zipfile
from dataclasses import dataclass
from typing import Any
from xml.parsers import expat
from xml.sax.saxutils import escape

from .mapping import MaskKeys
from .ooxml.package import _secure_parse

PART = "docProps/core.xml"
PREFIX = "# core-properties-recovery-v1 "
MARKER = b"KASHTANKA_CORE_PROPERTIES_V1:"
FIELDS = {
    "dc:creator": ("http://purl.org/dc/elements/1.1/}creator", "[DOC_AUTHOR]"),
    "cp:lastModifiedBy": (
        "http://schemas.openxmlformats.org/package/2006/metadata/core-properties}lastModifiedBy",
        "[DOC_LAST_MODIFIED_BY]",
    ),
}
LIMIT = 128 * 1024


class CoreMetadataError(ValueError):
    def __init__(self) -> None:
        super().__init__("Ключи не соответствуют свойствам этого документа. Используйте его собственный YAML.")


def _encoded(value: bytes) -> str:
    return base64.b64encode(value).decode("ascii")


def _digest(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _json(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def _yaml(keys: MaskKeys) -> str:
    value = keys.to_yaml() or "Профиль: russian-default\n"
    return value if value.endswith("\n") else value + "\n"


@dataclass(frozen=True)
class _Field:
    start: int
    end: int
    opening: str
    closing: str
    value: str


def _fields(data: bytes) -> tuple[dict[str, _Field], str]:
    if len(data) > LIMIT:
        raise CoreMetadataError
    root = _secure_parse(data)
    if root.tag != "{http://schemas.openxmlformats.org/package/2006/metadata/core-properties}coreProperties":
        raise CoreMetadataError
    encoding = root.getroottree().docinfo.encoding or "UTF-8"
    if data.startswith(b"\xff\xfe"):
        encoding = "utf-16-le"
    elif data.startswith(b"\xfe\xff"):
        encoding = "utf-16-be"
    depth = 0
    starts: dict[str, int] = {}
    result: dict[str, _Field] = {}
    by_uri = {spec[0]: name for name, spec in FIELDS.items()}
    parser = expat.ParserCreate(namespace_separator="}")

    def start(name: str, _attrs: dict) -> None:
        nonlocal depth
        depth += 1
        if depth == 2 and name in by_uri:
            if name in starts:
                raise CoreMetadataError
            starts[name] = parser.CurrentByteIndex

    def end(name: str) -> None:
        nonlocal depth
        if depth == 2 and name in by_uri:
            begin, at = starts[name], parser.CurrentByteIndex
            # Expat provides byte positions in the declared encoding. Parse only
            # the already-validated opening tag; quoted '>' is not a boundary.
            text = data[begin:].decode(encoding)
            quote = ""
            stop = 0
            for stop, char in enumerate(text):  # noqa: B007 - byte boundary used after the loop
                if char in {"'", '"'}:
                    quote = "" if quote == char else quote or char
                if char == ">" and not quote:
                    break
            opening = text[: stop + 1]
            lexical = re.match(r"<([^\s/>]+)", opening)
            if lexical is None:
                raise CoreMetadataError
            self_closing = opening.endswith("/>")
            closing = f"</{lexical[1]}>"
            if not self_closing:
                tail = data[at:].decode(encoding)
                closing = tail[: tail.index(">") + 1]
            finish = at if self_closing else at + len(closing.encode(encoding))
            element = root.find("{" + name)
            if element is None or any(isinstance(child.tag, str) for child in element):
                raise CoreMetadataError
            result[by_uri[name]] = _Field(
                begin, finish, opening[:-2] + ">" if self_closing else opening, closing, "".join(element.itertext())
            )
        depth -= 1

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.Parse(data, True)  # noqa: FBT003 - Expat final-input flag  # DTD/entities were rejected by _secure_parse first.
    return result, encoding


def _read(source: bytes) -> bytes | None:
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        infos = [info for info in archive.infolist() if info.filename == PART]
        if len(infos) > 1 or (infos and infos[0].file_size > LIMIT):
            raise CoreMetadataError
        return archive.read(PART) if infos else None


def _write(source: bytes, core: bytes, comment: bytes | None = None) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source)) as original, zipfile.ZipFile(output, "w") as archive:
        for info in original.infolist():
            archive.writestr(info, core if info.filename == PART else original.read(info))
        archive.comment = original.comment if comment is None else comment
    return output.getvalue()


def _edit(data: bytes, states: dict[str, str | None]) -> tuple[bytes, list[dict[str, object]]]:
    fields, encoding = _fields(data)
    edits = []
    for name, value in states.items():
        field = fields.get(name)
        if field is None:
            if value:
                raise CoreMetadataError
            continue
        replacement = (
            b""
            if value is None
            else (field.opening + escape(value).replace("\r", "&#13;") + field.closing).encode(encoding)
        )
        old = data[field.start : field.end]
        if value is not None and field.value == value:
            replacement = old
        if replacement != old:
            edits.append((field.start, field.end, old, replacement))
    shift = 0
    undo: list[dict[str, object]] = []
    for start, end, old, replacement in sorted(edits):
        undo.append({"offset": start + shift, "before": _encoded(old), "after": _encoded(replacement)})
        shift += len(replacement) - (end - start)
    for start, end, _old, replacement in sorted(edits, reverse=True):
        data = data[:start] + replacement + data[end:]
    return data, undo


class _MetadataKeys(MaskKeys):
    def __init__(self, original: MaskKeys, record: dict) -> None:
        self.__dict__.update(original.__dict__)
        self._original = original
        self._record = record

    def to_yaml(self) -> str:
        return _yaml(self._original) + PREFIX + _encoded(_json(self._record)) + "\n"


def mask_core_metadata(source: bytes, result: bytes, keys: MaskKeys, kind: str) -> tuple[bytes, MaskKeys]:
    before = _read(source)
    original = _fields(before)[0] if before is not None else {}
    states = {name: original[name].value if name in original else None for name in FIELDS}
    current = _read(result)
    if current is None:
        if any(states.values()):
            raise CoreMetadataError
        return result, keys
    replacements = {name: FIELDS[name][1] if value else value for name, value in states.items()}
    changed, undo = _edit(current, replacements)
    if not undo and not any(states.values()):
        return result, keys
    with zipfile.ZipFile(io.BytesIO(result)) as archive:
        previous = archive.comment
    record: dict[str, Any] = {
        "version": 1,
        "format": kind,
        "nonce": secrets.token_hex(16),
        "fields": states,
        "undo": undo,
        "previous_comment": _encoded(previous),
        "keys_sha256": _digest(_yaml(keys).encode()),
    }
    marker = MARKER + _digest(_json(record)).encode()
    result = _write(result, changed, marker)
    record["output_sha256"] = _digest(result)
    return result, _MetadataKeys(keys, record)


def has_core_metadata_keys(text: str) -> bool:
    lines = [line for line in text.splitlines() if line.startswith(PREFIX)]
    return (
        len(lines) == 1
        and len(lines[0]) < LIMIT * 8
        and bool(re.fullmatch(r"[A-Za-z0-9+/]+={0,2}", lines[0][len(PREFIX) :]))
    )


def unwrap_core_metadata(source: bytes, keys: str, kind: str) -> tuple[bytes, str, dict | None]:
    lines = keys.replace("\r\n", "\n").splitlines(keepends=True)
    records = [line for line in lines if line.startswith(PREFIX)]
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        marker = archive.comment
    if not records and not marker.startswith(MARKER):
        return source, keys, None
    try:
        if not has_core_metadata_keys(keys):
            raise CoreMetadataError
        record = json.loads(base64.b64decode(records[0][len(PREFIX) :].strip(), validate=True))
        expected = record.pop("output_sha256")
        remaining = "".join(line for line in lines if not line.startswith(PREFIX))
        if (
            marker != MARKER + _digest(_json(record)).encode()
            or expected != _digest(source)
            or record["keys_sha256"] != _digest(remaining.encode())
            or record["format"] != kind
            or record["version"] != 1
            or set(record["fields"]) != set(FIELDS)
        ):
            raise CoreMetadataError
        if (
            not isinstance(record["undo"], list)
            or len(record["undo"]) > 2
            or any(
                value is not None and (not isinstance(value, str) or len(value) > LIMIT)
                for value in record["fields"].values()
            )
        ):
            raise CoreMetadataError
        core = _read(source)
        if core is None:
            raise CoreMetadataError
        previous_offset = len(core) + 1
        for edit in reversed(record["undo"]):
            at = edit["offset"]
            old = base64.b64decode(edit["before"], validate=True)
            new = base64.b64decode(edit["after"], validate=True)
            if (
                type(at) is not int
                or not 0 <= at <= len(core)
                or at + len(new) > previous_offset
                or core[at : at + len(new)] != new
            ):
                raise CoreMetadataError
            core = core[:at] + old + core[at + len(new) :]
            previous_offset = at
        return (
            _write(source, core, base64.b64decode(record["previous_comment"], validate=True)),
            remaining,
            record["fields"],
        )
    except (ValueError, KeyError, TypeError, AttributeError, IndexError, UnicodeError) as error:
        raise CoreMetadataError from error


def restore_core_metadata(result: bytes, states: dict | None) -> bytes:
    if states is None:
        return result
    core = _read(result)
    if core is None:
        if any(states.values()):
            raise CoreMetadataError
        return result
    changed, _ = _edit(core, states)
    return _write(result, changed) if changed != core else result
