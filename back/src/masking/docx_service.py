"""
DOCX masking/restoration facade (Phase 5).

The real work happens in `masking.ooxml.package.transform_package`: an OPC-aware,
namespace-independent transformer over every text-bearing part. This module
keeps the public signatures used by the sync router and the worker, converting
the transformer's plain entity dicts into the API `MaskedEntity` schema and
building one document-wide `MaskKeys`.
"""

from collections.abc import Callable, Mapping

from .core_metadata import mask_core_metadata, restore_core_metadata, unwrap_core_metadata
from .mapping import MaskKeys
from .ooxml.package import (
    CoverageReport,
    OoxmlPackageError,
    apply_review_package,
    locate_review_selection,
    review_package,
    search_review_text,
    transform_package,
)
from .review_types import scoped_masker, validate_analysis
from .rule_based import RuleBasedMasker, get_masker, passport_context_found
from .schemas import MaskedEntity
from .variant_keys import bind_variant, unbind_variant

__all__ = [
    "CoverageReport",
    "OoxmlPackageError",
    "apply_docx_review_in_memory",
    "locate_docx_review_selection",
    "mask_docx_in_memory",
    "review_docx_in_memory",
    "search_docx_review_text",
    "unmask_docx_in_memory",
]


def mask_docx_in_memory(
    source_bytes: bytes,
    masker: RuleBasedMasker | None = None,
) -> tuple[bytes, list[MaskedEntity], MaskKeys, CoverageReport]:
    """
    Mask PII across the whole OPC package.

    One `MaskKeys` spans every processed part, so placeholder numbering is
    document-wide and deterministic. Unmodified ZIP entries are copied verbatim.
    """
    active = masker or get_masker()
    keys = MaskKeys()
    masked_bytes, raw_entities, _unused, coverage = transform_package(
        source_bytes,
        mode="mask",
        masker=active,
        keys=keys,
    )
    entities = [MaskedEntity(**item) for item in raw_entities]  # type: ignore[arg-type]
    masked_bytes, keys = mask_core_metadata(source_bytes, masked_bytes, keys, "docx")
    return masked_bytes, entities, keys, coverage


def unmask_docx_in_memory(
    source_bytes: bytes,
    placeholders: Mapping[str, str],
    *,
    keys_yaml: str = "",
) -> tuple[bytes, list[str], CoverageReport]:
    """
    Restore every placeholder across the whole OPC package.

    Returns (restored bytes, unused key values, coverage). A placeholder split
    across text nodes is collapsed into one value by the transformer.
    """
    source_bytes, _keys = unbind_variant(source_bytes, keys_yaml)
    source_bytes, _keys, metadata = unwrap_core_metadata(source_bytes, _keys, "docx")
    restored_bytes, _entities, unused, coverage = transform_package(
        source_bytes,
        mode="unmask",
        placeholders=placeholders,
    )
    return restore_core_metadata(restored_bytes, metadata), unused, coverage


def review_docx_in_memory(
    source_bytes: bytes,
    masker: RuleBasedMasker | None = None,
    *,
    include_amounts: bool = False,
    progress: Callable[[int], None] | None = None,
    paragraph_count: int = 0,
    selected_types: tuple[str, ...] | None = None,
) -> tuple[list[dict[str, object]], CoverageReport]:
    """Return detector proposals with OPC part/container/text-node locators."""
    proposals, coverage = review_package(
        source_bytes,
        scoped_masker(masker or get_masker(), selected_types),
        include_amounts="amount" in selected_types if selected_types is not None else include_amounts,
        progress=progress,
        paragraph_count=paragraph_count,
    )

    if selected_types is not None:
        for item in proposals:
            item["id"] = f"{item['id']}:{item['label']}"
    return proposals, coverage


def locate_docx_review_selection(
    source_bytes: bytes,
    *,
    container_text: str,
    text: str,
    start: int,
    end: int,
    label: str,
    part: str | None = None,
    container_index: int | None = None,
    selected_types: tuple[str, ...] | None = None,
    analysis_id: str | None = None,
) -> dict[str, object]:
    """Resolve user-selected text to an exact source document locator."""
    validate_analysis(source_bytes, "docx", selected_types, analysis_id)
    if selected_types is not None and label not in selected_types:
        raise ValueError("Выбранный тип данных выключен для этого анализа.")
    proposal = locate_review_selection(
        source_bytes,
        container_text=container_text,
        text=text,
        start=start,
        end=end,
        label=label,
        part_name=part,
        container_index=container_index,
    )
    if label == "passport_ru":
        proposal["context_found"] = passport_context_found(str(proposal["container_text"]), start, end)
    return proposal


def search_docx_review_text(
    source_bytes: bytes,
    *,
    text: str,
    label: str,
    selected_types: tuple[str, ...] | None = None,
    analysis_id: str | None = None,
) -> list[dict[str, object]]:
    """Find every case-insensitive reviewer-entered term in the DOCX."""
    validate_analysis(source_bytes, "docx", selected_types, analysis_id)
    if selected_types is not None and label not in selected_types:
        raise ValueError("Выбранный тип данных выключен для этого анализа.")
    proposals = search_review_text(source_bytes, text=text, label=label)
    if label == "passport_ru":
        for proposal in proposals:
            proposal["context_found"] = passport_context_found(
                str(proposal["container_text"]), int(proposal["start"]), int(proposal["end"])
            )
    return proposals


def apply_docx_review_in_memory(
    source_bytes: bytes,
    decisions: list[dict[str, object]],
    keys: MaskKeys | None = None,
    *,
    selected_types: tuple[str, ...] | None = None,
    analysis_id: str | None = None,
) -> tuple[bytes, list[dict[str, object]], MaskKeys, CoverageReport]:
    """Apply accepted review decisions to a fresh copy of the original DOCX."""
    validate_analysis(source_bytes, "docx", selected_types, analysis_id)
    if selected_types is not None and any(item.get("label") not in selected_types for item in decisions):
        raise ValueError("Решение относится к отключённому типу данных.")
    active_keys = keys or MaskKeys()
    result, entities, coverage = apply_review_package(source_bytes, decisions, active_keys)
    result, active_keys = mask_core_metadata(source_bytes, result, active_keys, "docx")
    if selected_types is not None:
        result, active_keys = bind_variant(result, active_keys, analysis_id or "", selected_types)
    return result, entities, active_keys, coverage
