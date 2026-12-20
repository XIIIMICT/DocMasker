"""Operator selection templates; independent of the immutable detector configuration."""

from __future__ import annotations

import hashlib
import json
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query

from src.config import get_settings
from src.errors import ApiError, error_responses

from .executor import run_blocking
from .profile_types import Format, ProfileSnapshot, SnapshotRequest
from .review_types import ReviewTypesError, catalogue, selected_types

REGISTRY_VERSION = 1
PROFILE_SCHEMA_VERSION = 1
# Grouping metadata references existing catalogue IDs, never localized duplicates.
GROUPS = {
    "personal": "Персональные данные",
    "organizations": "Организации",
    "financial": "Финансовые сведения",
    "contacts": "Контактные сведения",
}
GROUP_BY_ID = {
    "person": "personal",
    "address": "personal",
    "snils": "personal",
    "passport_ru": "personal",
    "organization": "organizations",
    "amount": "financial",
    "bank_details": "financial",
    "phone": "contacts",
    "email": "contacts",
    "link": "contacts",
}
BUILTINS = (
    ("ai", "Передача в нейросеть", "Все категории, кроме сумм"),
    ("external", "Передача третьим лицам", "Все категории, кроме организаций и сумм"),
    ("public", "Публичное размещение", "Все доступные категории, включая организации и суммы"),
)

# Selection presets changed by the maintainer; version 1 snapshots stay historical.
BUILTIN_VERSION = 2
BUILTIN_EXCLUDED = {
    "ai": frozenset({"amount"}),
    "external": frozenset({"organization", "amount"}),
    "public": frozenset(),
}


def profile_catalogue(kind: Format) -> dict:
    """Project supported types from the existing format policy without changing legacy defaults."""
    result = catalogue("docx" if kind == "pdf" else kind)
    labels = result["labels"]
    return {
        **result,
        "format": kind,
        "registry_version": REGISTRY_VERSION,
        "schema_version": PROFILE_SCHEMA_VERSION,
        "groups": [{"id": key, "title": title} for key, title in GROUPS.items()],
        "attributes": [
            {
                **item,
                "group": GROUP_BY_ID[item["id"]],
                "support_status": "supported",
                "sensitivity_class": "confidential",
                "detector_version": f"ruleset-{get_settings().masking_ruleset_version}",
                "supported_formats": [
                    fmt
                    for fmt in ("text", "docx", "xlsx", "pdf")
                    if item["id"] in {row["id"] for row in catalogue("docx" if fmt == "pdf" else fmt)["labels"]}
                ],
            }
            for item in labels
        ],
        "profiles": [
            {
                "id": key,
                "name": name,
                "description": description,
                "schema_version": PROFILE_SCHEMA_VERSION,
                "profile_version": BUILTIN_VERSION,
                "attribute_ids": [item["id"] for item in labels if item["id"] not in BUILTIN_EXCLUDED[key]],
                "builtin": True,
            }
            for key, name, description in BUILTINS
        ],
        "limitations": (
            [
                "OCR может пропускать данные. Проверяйте все страницы.",
                "По умолчанию PDF необратим без YAML. Отдельные пиксельные ключи доступны при явном выборе обратимого экспорта.",
            ]
            if kind == "pdf"
            else result["limitations"]
        ),
    }


def snapshot(request: SnapshotRequest) -> dict:
    if request.registry_version != REGISTRY_VERSION:
        raise ReviewTypesError("Каталог типов изменился. Откройте профили заново.")
    if request.profile_id in {row[0] for row in BUILTINS} and request.profile_version not in {1, BUILTIN_VERSION}:
        raise ReviewTypesError("Версия профиля изменилась. Выберите профиль заново.")
    chosen = selected_types("docx" if request.format == "pdf" else request.format, request.attribute_ids)
    value = {
        **request.model_dump(),
        "attribute_ids": list(chosen),
        "schema_version": PROFILE_SCHEMA_VERSION,
        "engine_version": f"ruleset-{get_settings().masking_ruleset_version}",
    }
    # This descriptive snapshot does not replace the source-bound review analysis ID.
    value["snapshot_id"] = hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()
    return value


def parse_snapshot(raw: str | None, kind: Format, chosen: tuple[str, ...] | None) -> dict | None:
    """Validate session-only metadata against the actual explicit detector selection."""
    if raw is None:
        return None
    try:
        value = json.loads(raw)
        if not isinstance(value, dict) or set(value) != {
            *SnapshotRequest.model_fields,
            "schema_version",
            "snapshot_id",
            "engine_version",
        }:
            raise ValueError  # noqa: TRY301 - classified without submitted values below
        request = SnapshotRequest.model_validate({key: value[key] for key in SnapshotRequest.model_fields})
        canonical = snapshot(request)
        if canonical != value or request.format != kind or chosen is None or list(chosen) != canonical["attribute_ids"]:
            raise ValueError  # noqa: TRY301 - classified without submitted values below
    except (ValueError, TypeError, KeyError) as error:
        raise ReviewTypesError("Настройки профиля не совпадают с анализом. Выберите профиль заново.") from error
    return canonical


def checked_snapshot(value: object, kind: Format) -> ProfileSnapshot:
    """Revalidate the complete snapshot at admission and again before worker cache access."""
    try:
        if isinstance(value, str):
            if len(value.encode("utf-8")) > 8192:
                raise ValueError  # noqa: TRY301 - mapped to a fixed public message below
            parsed = ProfileSnapshot.model_validate_json(value)
        else:
            parsed = ProfileSnapshot.model_validate(value)
        parse_snapshot(parsed.model_dump_json(), kind, tuple(parsed.attribute_ids))
    except (ValueError, TypeError) as error:
        raise ReviewTypesError(
            "Профиль не соответствует формату или версии анализа. Выберите профиль заново."
        ) from error
    return parsed


def requested_snapshot(value: object, kind: Format) -> ProfileSnapshot | None:
    if value is None:
        return None
    try:
        return checked_snapshot(value, kind)
    except ReviewTypesError as error:
        raise ApiError("invalid_profile", str(error), 422) from error


router = APIRouter(tags=["masking"])


@router.get(
    "/masking-profiles",
    responses={200: {"description": "Format-aware review categories and selection presets."}, **error_responses(422)},
)
async def profiles_endpoint(kind: Annotated[Format, Query(alias="format")]) -> dict:
    return await run_blocking(profile_catalogue, kind)


@router.post(
    "/masking-profiles/snapshot",
    responses={200: {"description": "Validated immutable review-selection snapshot."}, **error_responses(422)},
)
async def snapshot_endpoint(request: SnapshotRequest) -> ProfileSnapshot:
    try:
        return ProfileSnapshot.model_validate(await run_blocking(snapshot, request))
    except ReviewTypesError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
