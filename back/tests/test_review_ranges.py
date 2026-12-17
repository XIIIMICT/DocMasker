"""Source range validation for manual review edits."""

import pytest

from src.masking.review_ranges import source_grapheme_boundaries, validate_source_range


def test_source_grapheme_boundaries_include_empty_and_full_text_offsets() -> None:
    assert source_grapheme_boundaries("") == frozenset({0})
    assert source_grapheme_boundaries("Документ") == frozenset(range(9))


def test_validate_source_range_accepts_complete_graphemes() -> None:
    text = "е\u0308 Иван"
    boundaries = source_grapheme_boundaries(text)

    validate_source_range(text, 0, 2, boundaries=boundaries)
    validate_source_range(text, 3, 7, boundaries=boundaries)


@pytest.mark.parametrize(("start", "end"), [(-1, 1), (2, 2), (3, 2), (0, 8)])
def test_validate_source_range_rejects_empty_or_out_of_bounds_ranges(start: int, end: int) -> None:
    with pytest.raises(ValueError, match="Границы фрагмента"):
        validate_source_range("е\u0308 Иван", start, end)


@pytest.mark.parametrize(("start", "end"), [(0, 1), (1, 2)])
def test_validate_source_range_rejects_partial_combining_character(start: int, end: int) -> None:
    with pytest.raises(ValueError, match="целый символ"):
        validate_source_range("е\u0308", start, end)


def test_validate_source_range_accepts_full_emoji_sequence() -> None:
    text = "👩\u200d💻"
    validate_source_range(text, 0, len(text))


def test_validate_source_range_can_reuse_precomputed_boundaries() -> None:
    text = "Иван"
    boundaries = source_grapheme_boundaries(text)

    validate_source_range(text, 0, 2, boundaries=boundaries)
