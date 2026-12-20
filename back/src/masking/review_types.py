"""Format-specific review selection, immutable analysis identity and provider routing."""

from __future__ import annotations

import hashlib
import json
from functools import lru_cache
from pathlib import Path
from typing import TYPE_CHECKING, Literal, NotRequired, TypedDict, cast

import yaml12

from src.config import get_settings

from .config import KNOWN_LABELS, MaskingConfigError, get_config
from .rule_based import RuleBasedMasker

if TYPE_CHECKING:
    from collections.abc import Sequence


Format = Literal["text", "docx", "xlsx"]
SELECTION_VERSION = 1


class FormatPolicy(TypedDict):
    supported: list[str]
    default: list[str]


class ReviewPolicy(TypedDict):
    formats: dict[Format, FormatPolicy]
    personal_types: list[str]


class ReviewCatalogue(TypedDict):
    format: Format
    labels: list[dict[str, str]]
    default_types: list[str]
    personal_types: list[str]
    limitations: list[str]


class AnalysisContext(TypedDict):
    profile_snapshot: NotRequired[dict]
    id: str
    source_sha256: str
    selected_types: list[str]
    format: Format


class ReviewTypesError(ValueError):
    """Value-free public failure of a requested selection or stale analysis."""


@lru_cache(maxsize=1)
def policy() -> ReviewPolicy:
    path = Path(get_settings().masking_config_dir) / "review_types.yaml"
    if not path.exists():
        path = Path(__file__).resolve().parents[2] / "config/masking/review_types.yaml"
    try:
        raw = yaml12.parse_yaml(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict) or raw.get("schema_version") != 1:
            raise ValueError  # noqa: TRY301 - configuration failure is classified below
        personal = raw["personal_types"]
        if not isinstance(personal, list) or not set(personal) <= KNOWN_LABELS - {"organization", "amount"}:
            raise ValueError  # noqa: TRY301 - configuration failure is classified below
        formats = raw["formats"]
        if not isinstance(formats, dict):
            raise TypeError  # noqa: TRY301 - configuration failure
        for kind in ("text", "docx", "xlsx"):
            entry = cast("FormatPolicy", formats[kind])
            for field in ("supported", "default"):
                value = entry[field]
                if not isinstance(value, list) or not value or len(set(value)) != len(value):
                    raise ValueError  # noqa: TRY301 - configuration failure is classified below
                if not set(value) <= KNOWN_LABELS:
                    raise ValueError  # noqa: TRY301 - configuration failure is classified below
            if not set(entry["default"]) <= set(entry["supported"]):
                raise ValueError  # noqa: TRY301 - configuration failure is classified below
    except (OSError, ValueError, TypeError, KeyError) as error:
        raise MaskingConfigError("Некорректная конфигурация выбора типов документов.") from error
    return cast("ReviewPolicy", raw)


def catalogue(kind: Format) -> ReviewCatalogue:
    configured = policy()
    entry = configured["formats"][kind]
    labels = [
        {"id": label, "title": title} for label, title in get_config().labels.entries if label in entry["supported"]
    ]
    supported = {item["id"] for item in labels}
    return {
        "format": kind,
        "labels": labels,
        "default_types": [label for label in entry["default"] if label in supported],
        "personal_types": [label for label in configured["personal_types"] if label in supported],
        "limitations": ["Названия листов Excel не проверяются и не меняются."] if kind == "xlsx" else [],
    }


def selected_types(kind: Format, values: object) -> tuple[str, ...]:
    allowed = [item["id"] for item in catalogue(kind)["labels"]]
    if (
        not isinstance(values, (list, tuple))
        or not values
        or any(not isinstance(item, str) or item not in allowed for item in values)
        or len(set(values)) != len(values)
    ):
        raise ReviewTypesError("Выберите хотя бы один поддерживаемый тип данных без повторов и неизвестных типов.")
    return tuple(label for label in allowed if label in values)


def parse_types(kind: Format, raw: str | None) -> tuple[str, ...] | None:
    if raw is None:
        return None
    try:
        return selected_types(kind, json.loads(raw))
    except (ValueError, TypeError) as error:
        raise ReviewTypesError(
            "Выберите хотя бы один поддерживаемый тип данных без повторов и неизвестных типов."
        ) from error


def analysis_context(source: bytes, kind: Format, labels: Sequence[str], context: object = None) -> AnalysisContext:
    chosen = selected_types(kind, labels)
    source_hash = hashlib.sha256(source).hexdigest()
    identity = {
        "version": SELECTION_VERSION,
        "format": kind,
        "source_sha256": source_hash,
        "selected_types": chosen,
        "rules": get_config().digest,
        "policy": policy(),
        "context": context,
    }
    digest = hashlib.sha256(json.dumps(identity, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return {"id": digest, "source_sha256": source_hash, "selected_types": list(chosen), "format": kind}


def validate_analysis(
    source: bytes, kind: Format, labels: Sequence[str] | None, analysis_id: str | None, context: object = None
) -> None:
    if labels is None:
        if analysis_id:
            raise ReviewTypesError("Набор типов анализа не передан. Повторите анализ исходного документа.")
        return
    if not analysis_id or analysis_context(source, kind, labels, context)["id"] != analysis_id:
        raise ReviewTypesError("Исходник, набор типов или версия анализа изменились. Выполните анализ заново.")


class SelectedReviewMasker(RuleBasedMasker):
    """Reuse warmed providers with the original detection and overlap algorithms."""

    review_selection_version = SELECTION_VERSION

    def __init__(self, base: RuleBasedMasker, labels: Sequence[str]) -> None:
        # Extractors stay thread-confined. Only the local routing labels differ;
        # neither shared configuration nor the original masker is mutated.
        self.__dict__.update(base.__dict__)
        self.labels = tuple(labels)
        self.include_selected_amounts = "amount" in self.labels


def scoped_masker(masker: RuleBasedMasker, labels: Sequence[str] | None) -> RuleBasedMasker:
    return SelectedReviewMasker(masker, labels) if labels is not None else masker
