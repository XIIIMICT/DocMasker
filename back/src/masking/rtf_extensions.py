"""RTF structural types, bounded private layers and deferred OCR boundary."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Literal, Protocol

from src.masking.rtf_metadata import scalar

# No OLE or linked-object adapter exists, including for the future OCR phase.
PERMANENTLY_BLOCKED = frozenset(
    {
        "object",
        "objdata",
        "objlink",
        "objautlink",
        "objemb",
        "objupdate",
        "macro",
        "macros",
        "vba",
        "field",
        "fldinst",
        "fldrslt",
        "filetbl",
        "pgptbl",
        "bin",
    }
)
DEFERRED_TEXT = frozenset(
    {"revisions", "revised", "deleted", "revauth", "revdttm", "v", "webhidden", "annotation", "mstart", "mstop"}
)
DEFERRED_MEDIA = frozenset({"pict", "shppict", "nonshppict"})


@dataclass(frozen=True, slots=True)
class CellSpan:
    """Ancestor coordinates distinguish nested tables at the same row/column."""

    ancestors: tuple[tuple[int, int, int], ...]
    table: int
    row: int
    column: int
    row_span: int
    column_span: int


@dataclass(frozen=True, slots=True)
class TextLayer:
    kind: Literal["body", "insertion", "deletion", "annotation", "hidden"]
    cell: CellSpan | None
    text: str = field(repr=False)


class RasterOCR(Protocol):
    """
    Future adapter to the local PDF OCR worker after bounded raster decoding.

    No file paths, URLs, embedded streams or OLE objects may cross this boundary.
    """

    def recognize(self, *, rgb: bytes, width: int, height: int) -> tuple[TextLayer, ...]: ...


# Only scalar groups can be projected. Unknown/nested instructions stay blocked.
_LAYER = re.compile(
    rb"\{\\(?:(v|webhidden|revised|deleted)1?|\*\\(annotation))"
    rb"(?:\\revauth([0-9]{1,5}))?(?:\\revdttm([0-9]{1,10}))? ([^{}]++)\}"
)
_LAYER_TEXT = re.compile(rb"(?:[^{}\\\x00-\x1f]++|\\'[a-fA-F0-9]{2}|\\u-?[0-9]{1,5} ?[?_])++")
_TOGGLE = re.compile(
    rb"\\(v|webhidden)1? ((?:[^{}\\\x00-\x1f]++|\\'[a-fA-F0-9]{2}|\\u-?[0-9]{1,5} ?[?_])++)"
    rb"\\(?:\1)0(?![0-9]) ?"
)
NEST = re.compile(rb"\{\\\*\\nesttableprops\\trowd ?\\itap2 ?((?:\\cellx[0-9]{1,6} ?){1,128})\\nestrow ?\}")


def private_layer(data: bytes, start: int, codec: str, uc: int, tracking: bool) -> tuple[TextLayer, int] | None:
    if data[start] == 92:
        run = _TOGGLE.match(data, start, start + 32768)
        if not run:
            return None
        text = scalar(run[2], codec, uc)
        if not text.strip():
            raise ValueError
        return TextLayer("hidden", None, text), run.end()
    match = _LAYER.match(data, start, start + 32768)
    if not match:
        return None
    word = match[1] or match[2]
    revision = word in (b"revised", b"deleted")
    if (revision and not tracking) or (not revision and (match[3] or match[4])):
        raise ValueError
    if not _LAYER_TEXT.fullmatch(match[5]):
        raise ValueError
    text = scalar(match[5], codec, uc)
    if not text.strip():
        raise ValueError
    if word == b"annotation":
        return TextLayer("annotation", None, text), match.end()
    if revision:
        return TextLayer("insertion" if word == b"revised" else "deletion", None, text), match.end()
    return TextLayer("hidden", None, text), match.end()
