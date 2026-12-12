"""Bounded Word metadata grammars for the confined RTF child only."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from xml.etree.ElementTree import ParseError

from defusedxml.common import DefusedXmlException
from defusedxml.ElementTree import fromstring


# RTF 1.9.1, Custom XML Data Properties. A flattened OLE stream is never XML input.
def empty_datastore(raw: bytes) -> bool:
    if raw == rb"{\*\datastore }":
        return True
    payload = raw[len(rb"{\*\datastore ") : -1]
    if not raw.startswith(rb"{\*\datastore ") or not raw.endswith(b"}") or len(raw) > 32768:
        return False
    if re.fullmatch(rb"(?:[\da-fA-F]{2})++", payload):
        payload = bytes.fromhex(payload.decode("ascii"))
    # Reject declarations, comments, processing instructions, DTDs and entities.
    # An arbitrary tag/namespace may itself encode private data.
    if not payload.startswith(b"<") or any(t in payload for t in (b"<!", b"<?", b"&", b"\x00")):
        return False
    try:
        root = fromstring(payload.decode("utf-8"), forbid_dtd=True, forbid_entities=True, forbid_external=True)
    except ParseError, UnicodeError, DefusedXmlException, ValueError:
        return False
    return (
        root.tag in {"root", "datastore"}
        and not root.attrib
        and not len(root)
        and not root.text
        and bool(re.fullmatch(rb"<(root|datastore) *(?:/>|></\1>)", payload))
    )


@dataclass(frozen=True, slots=True)
class Property:
    kind: int
    name: str = field(repr=False)
    value: str = field(repr=False)


# RTF 1.9.1, User-Defined Document Properties. Link values are never accepted.
_PROPERTY = re.compile(
    rb"\{\{\\propname ([^{}]{1,2048}+)\}[ \r\n\t]*\\proptype(3|5|11|30|64)[ \r\n\t]*\{\\staticval ([^{}]{0,8192}+)\}\}"
)
_CHAR = re.compile(rb"\\u(-?\d{1,5}) ?[?_]|\\'([a-fA-F0-9]{2})|([^\\]++)")


def _scalar(raw: bytes, codec: str, uc: int) -> str:
    pos = 0
    units = bytearray()
    while pos < len(raw):
        token = _CHAR.match(raw, pos)
        if not token:
            raise ValueError
        if token[1]:
            n = int(token[1])
            if uc != 1 or not -32768 <= n <= 32767:
                raise ValueError
            units.extend((n & 65535).to_bytes(2, "little"))
        else:
            chunk = bytes([int(token[2], 16)]) if token[2] else token[3]
            units.extend(chunk.decode(codec).encode("utf-16-le"))
        pos = token.end()
    result = units.decode("utf-16-le")
    if result and not result.isprintable():
        raise ValueError
    return result


def read_properties(raw: bytes, codec: str, uc: int) -> tuple[Property, ...]:
    if len(raw) > 32768 or not raw.startswith(rb"{\*\userprops") or not raw.endswith(b"}"):
        raise ValueError
    body = raw[len(rb"{\*\userprops") : -1].strip(b" \r\n\t")
    props: list[Property] = []
    names = set()
    while body:
        item = _PROPERTY.match(body)
        if not item or len(props) >= 64:
            raise ValueError
        name = _scalar(item[1], codec, uc)
        kind = int(item[2])
        value = _scalar(item[3], codec, uc)
        if not name.strip() or name.casefold() in names:
            raise ValueError
        if kind == 3 and (not re.fullmatch(r"-?[0-9]{1,10}", value) or not -(2**31) <= int(value) < 2**31):
            raise ValueError
        if kind == 5 and not re.fullmatch(r"-?[0-9]{1,32}(?:\.[0-9]{1,32})?", value):
            raise ValueError
        if kind == 11 and value not in {"0", "1", "-1", "true", "false"}:
            raise ValueError
        if kind == 64 and date.fromisoformat(value).isoformat() != value:
            raise ValueError
        props.append(Property(kind, name, value))
        names.add(name.casefold())
        body = body[item.end() :].lstrip(b" \t\r\n")
    return tuple(props)
