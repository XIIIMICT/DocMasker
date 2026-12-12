"""Strict hexadecimal inline pictures. Never invoke codecs during preflight."""

import re
from dataclasses import dataclass, field

WRAPPER = rb"{\*\shppict"
PREFIX = rb"{\pict"
_HEADER = re.compile(
    rb"\{\\pict\\(pngblip|jpegblip)(?:\\(?:picwgoal|pichgoal|picscalex|picscaley|picw|pich)[1-9][0-9]{0,6}){0,6}[ \r\n]+"
)
_HEX = re.compile(rb"[0-9a-fA-F \r\n]++")
MAX_BYTES = 2 * 1024**2


@dataclass(frozen=True, slots=True)
class Picture:
    codec: str
    payload: bytes = field(repr=False)


def extract(data: bytes, start: int) -> tuple[Picture, int]:
    wrapped = data.startswith(WRAPPER, start)
    header = _HEADER.match(data, start + len(WRAPPER) * wrapped)
    if not header:
        raise ValueError
    end = data.find(b"}", header.end(), header.end() + MAX_BYTES * 2 + 131072)
    if end < 0 or not _HEX.fullmatch(data, header.end(), end):
        raise ValueError
    payload = bytes.fromhex(data[header.end() : end])
    if not 0 < len(payload) <= MAX_BYTES or (wrapped and data[end + 1 : end + 2] != b"}"):
        raise ValueError
    return Picture("PNG" if header[1] == b"pngblip" else "JPEG", payload), end + 1 + wrapped
