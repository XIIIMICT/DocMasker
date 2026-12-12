"""Non-executable extension boundaries. No new parser is enabled by these types."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal, Protocol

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
