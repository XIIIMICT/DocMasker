"""Validate source code-point ranges without changing or normalizing their text."""

import unicodedata
from collections.abc import Iterable
from typing import Protocol, cast


class _GraphemeSegment(Protocol):
    @property
    def end(self) -> int: ...


def source_grapheme_boundaries(text: str) -> frozenset[int]:
    """Segment the whole source paragraph, including graphemes split across runs."""
    # Python 3.15.2 returns Segment objects; the checker still annotates them as str.
    segments = cast("Iterable[_GraphemeSegment]", unicodedata.iter_graphemes(text))
    return frozenset({0, *(segment.end for segment in segments)})


def validate_source_range(text: str, start: int, end: int, *, boundaries: frozenset[int] | None = None) -> None:
    """Reject empty/out-of-bounds ranges and partial Unicode grapheme clusters."""
    if start < 0 or end <= start or end > len(text):
        raise ValueError("Границы фрагмента не совпадают с исходным документом.")
    valid = source_grapheme_boundaries(text) if boundaries is None else boundaries
    if start not in valid or end not in valid:
        raise ValueError("Выделите целый символ с комбинирующим знаком.")
