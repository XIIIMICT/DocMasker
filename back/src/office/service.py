"""Owner-scoped orchestration for a single Office review and confirmation."""

from __future__ import annotations

import io
import json
import zipfile
from contextlib import suppress
from datetime import datetime
from typing import Any, Literal, NoReturn

from fastapi import status

from src.config import get_settings
from src.errors import ApiError
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.repository import JobNotFoundError
from src.jobs.routing import enqueue
from src.masking.profiles import checked_snapshot
from src.masking.review_types import analysis_context
from src.office.dependencies import office_repository, office_store
from src.office.jobs import encoded
from src.office.limits import MAX_DECISIONS
from src.office.recovery import RecoveryError, restore_original
from src.office.repository import OfficeConflictError, OfficeNotFoundError
from src.office.storage import digest
from src.office.version import engine_version
lazy from src.masking.profile_types import ProfileSnapshot


def _conflict() -> NoReturn:
    raise OfficeConflictError


_MAX_ARTIFACT = 40 * 1024 * 1024
_SAFE_ERRORS = {
    "invalid_document",
    "unsupported_document",
    "unsupported_workbook",
    "format_mismatch",
    "unreviewable_content",
    "pending_decisions",
    "invalid_decisions",
    "no_matches_confirmation_required",
    "overlapping_masks",
    "marker_collision",
    "formula_target",
    "unsupported_formula",
    "accepted_value_remains",
    "native_unavailable",
    "unsupported_content",
    "unsupported_word_field",
    "external_relationship",
    "docx_custom_xml",
    "invalid_package",
    "invalid_configuration",
    "dependency_unavailable",
    "artifact_io",
    "unsupported_rtf",
    "conversion_failed",
    "conversion_mismatch",
    "rtf_active_content",
    "file_too_large",
}
_MESSAGES = {
    "native_unavailable": "Импорт RTF сейчас недоступен. Попробуйте позже.",
    "unsupported_rtf": "Этот RTF содержит неподдерживаемые элементы.",
    "conversion_failed": "Не удалось преобразовать RTF в документ Word.",
    "conversion_mismatch": "Не удалось подтвердить сохранение содержимого RTF при преобразовании.",
    "rtf_active_content": "RTF содержит неподдерживаемые активные элементы или внешние ссылки.",
    "file_too_large": "Размер документа превышает допустимый.",
    "queue_unavailable": "Не удалось поставить документ в очередь. Начните анализ заново.",
    "unsupported_formula": "Книга содержит неподдерживаемые формулы.",
    "formula_target": "Выбранный фрагмент используется формулой. Измените решение перед подтверждением.",
    "pending_decisions": "Примите или отклоните все найденные фрагменты.",
    "no_matches_confirmation_required": "Подтвердите обработку документа без найденных совпадений.",
    "overlapping_masks": "Выбранные диапазоны пересекаются. Измените решения.",
    "invalid_decisions": "Решения устарели. Проверьте документ заново.",
    "invalid_configuration": "Настройки или исходный документ изменились. Начните анализ заново.",
}


def error_detail(code: str | None) -> str | None:
    if not code:
        return None
    return _MESSAGES.get(code, "Не удалось обработать документ.")


def _document_format(kind: str) -> Literal["docx", "xlsx"]:
    return "xlsx" if kind in {"xlsx", "xlsm"} else "docx"


def _extension(kind: str) -> str:
    return "xlsx" if kind in {"xlsx", "xlsm"} else "docx"


def _read_archive(data: bytes, expected: set[str]) -> dict[str, bytes]:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = archive.infolist()
            if {entry.filename for entry in entries} != expected or len(entries) != len(expected):
                _conflict()
            if any(entry.file_size > _MAX_ARTIFACT or entry.is_dir() for entry in entries):
                _conflict()
            return {entry.filename: archive.read(entry) for entry in entries}
    except (ValueError, KeyError, zipfile.BadZipFile, RuntimeError) as error:
        raise OfficeConflictError from error


def display_name(value: str | None) -> str:
    name = (value or "").replace("\\", "/").rsplit("/", 1)[-1]
    return "".join(character for character in name if character.isprintable()).strip()[:200]


def create(
    owner: str,
    kind: str,
    source: bytes,
    selection: ProfileSnapshot,
    filename: str | None = None,
    processing_profile: str = "basic",
    handoff: dict[str, Any] | None = None,
    *,
    defer_handler: bool = False,
) -> dict[str, Any]:
    if (
        kind not in {"docx", "xlsx", "xlsm", "rtf"}
        or not source
        or len(source) > get_settings().max_upload_mb * 1024**2
    ):
        msg = "invalid_document"
        raise ApiError(msg, "Выберите поддерживаемый документ Office.", status.HTTP_422_UNPROCESSABLE_CONTENT)
    from src.processing_profiles import load, require  # noqa: PLC0415

    security = load(processing_profile)
    if not defer_handler:
        require(security.profile, "office")
    valid = source.startswith(b"{\\rtf") if kind == "rtf" else source.startswith(b"PK\x03\x04")
    if not valid:
        msg = "format_mismatch"
        raise ApiError(msg, "Содержимое файла не соответствует его формату.", status.HTTP_422_UNPROCESSABLE_CONTENT)
    profile = checked_snapshot(selection, _document_format(kind))
    handoff_data: bytes | None = None
    if handoff is not None:
        from src.masking.xlsx_manual_money import ManualMoneySelection  # noqa: PLC0415

        review = handoff.get("money_review") if isinstance(handoff, dict) else None
        manual = review.get("manual") if isinstance(review, dict) else None
        if (
            kind != "xlsx"
            or handoff.get("version") != 1
            or handoff.get("source_sha256") != digest(source)
            or not isinstance(review, dict)
            or review.get("source_sha256") != digest(source)
            or not isinstance(manual, list)
            or len(manual) > 1000
        ):
            msg_0 = "invalid_handoff"
            raise ApiError(msg_0, "Распознанные суммы не соответствуют исходной книге.", 422)
        try:
            selections = [ManualMoneySelection.model_validate(item).model_dump() for item in manual]
        except ValueError as error:
            msg_0 = "invalid_handoff"
            raise ApiError(msg_0, "Не удалось передать предложения сумм.", 422) from error
        if "amount" in profile.attribute_ids:
            handoff_data = encoded({"source_sha256": digest(source), "manual": selections})
            if len(handoff_data) > 2 * 1024**2:
                msg_0 = "invalid_handoff"
                raise ApiError(msg_0, "Слишком много предложений сумм.", 413)
    repo, files = office_repository(), office_store()
    row = repo.create(
        owner,
        kind,
        digest(source),
        profile=profile.model_dump(),
        processing_profile=security.profile,
        catalog_version=str(profile.registry_version),
    )
    identifier = str(row["id"])
    try:
        files.write(identifier, f"original.{kind}", source)
        if handoff_data is not None:
            files.write(identifier, "handoff.json", handoff_data)
        name = display_name(filename)
        if name:
            files.write(identifier, "name.txt", name.encode("utf-8"))
        launch(owner, identifier, 1, "review", defer_handler=defer_handler)
    except Exception:
        with suppress(OfficeNotFoundError):
            repo.soft_delete(identifier, owner)
        files.delete(identifier)
        raise
    return state(owner, identifier)


def launch(
    owner: str,
    identifier: str,
    revision: int,
    operation: str,
    *,
    allow_no_matches: bool = False,
    defer_handler: bool = False,
) -> dict[str, Any]:
    from src.processing_profiles import load, require  # noqa: PLC0415

    repo, files = office_repository(), office_store()
    previous = repo.get(identifier, owner)
    security = load(previous["processing_profile"])
    if not defer_handler:
        require(security.profile, "office")
    row = repo.reserve(identifier, owner, revision, operation)
    token = str(row["operation_token"])
    try:
        name = (
            f"original.{row['kind']}"
            if operation == "review"
            else f"normalized-{row['normalized_sha256']}.{_extension(row['kind'])}"
        )
        source = files.read(identifier, name, limit=_MAX_ARTIFACT)
        options = encoded(
            {"document_id": identifier, "revision": revision, "token": token, "allow_no_matches": allow_no_matches}
        )
        accepted = enqueue(
            "office_review" if operation == "review" else "office_confirm",
            input_bytes=source,
            keys_bytes=options,
            owner_sub=owner,
            job_policy={"processing_profile": security.profile},
            processing_lane=security.lane,
        )
        if not repo.attach_job(identifier, owner, token, accepted.job_id, operation):
            with suppress(JobNotFoundError):
                job_repository().request_cancel(accepted.job_id, owner_sub=owner)
            _conflict()
    except Exception:
        repo.mark_failed(identifier, owner, token, "queue_unavailable")
        raise
    return {"id": identifier, "job_id": accepted.job_id}


def reconcile(owner: str, identifier: str) -> dict[str, Any]:
    repo, files, jobs = office_repository(), office_store(), job_repository()
    row = repo.get(identifier, owner)
    if row["state"] not in {"queued", "processing", "read"} or not row["operation_token"]:
        return row
    operation = "confirm" if row["normalized_sha256"] else "review"
    job_id = row[f"{operation}_job_id"]
    if job_id is None:
        repo.expire_unattached(identifier, owner, str(row["operation_token"]))
        return repo.get(identifier, owner)
    token = str(row["operation_token"])
    try:
        job = jobs.get(str(job_id), owner_sub=owner)
    except JobNotFoundError:
        repo.mark_failed(identifier, owner, token, "artifact_expired")
        return repo.get(identifier, owner)
    if job.status in {"failed", "cancelled", "expired"}:
        code = job.error_code if job.error_code in _SAFE_ERRORS else "processing_failed"
        repo.mark_failed(identifier, owner, token, code)
        return repo.get(identifier, owner)
    if job.status != "succeeded" or not job.result_key:
        return row
    try:
        data = artifact_store().read_result(job.result_key)
        extension = _extension(row["kind"])
        if operation == "review":
            entries = _read_archive(data, {f"normalized.{extension}", "analysis.json"})
            normalized, analysis = entries[f"normalized.{extension}"], entries["analysis.json"]
            payload = json.loads(analysis)
            selection = checked_snapshot(row["profile"], _document_format(row["kind"]))
            expected = analysis_context(
                normalized, _document_format(row["kind"]), selection.attribute_ids, selection.model_dump()
            )
            if payload["analysis"] != expected or payload["engine"] != engine_version():
                _conflict()
            converter = payload["converter"]
            if not isinstance(converter, str) or not converter or len(converter) > 128:
                _conflict()
            normalized_hash, analysis_hash = digest(normalized), digest(analysis)
            decisions = encoded([])
            decisions_hash = digest(decisions)
            files.write(identifier, f"normalized-{normalized_hash}.{extension}", normalized)
            files.write(identifier, f"analysis-{analysis_hash}.json", analysis)
            files.write(identifier, f"decisions-{decisions_hash}.json", decisions)
            repo.reviewed(
                identifier,
                owner,
                token,
                str(job_id),
                normalized_sha256=normalized_hash,
                analysis_artifact=f"analysis-{analysis_hash}.json",
                analysis_sha256=analysis_hash,
                decisions_sha256=decisions_hash,
                engine_version=payload["engine"],
                converter_version=converter,
            )
        else:
            entries = _read_archive(data, {f"result.{extension}", "keys.yaml", "binding.json"})
            result, capsule = entries[f"result.{extension}"], entries["keys.yaml"]
            binding = json.loads(entries["binding.json"])
            result_hash = digest(result)
            expected_binding = {
                "source_sha256": row["normalized_sha256"],
                "decisions_sha256": row["decisions_sha256"],
                "result_sha256": result_hash,
                "engine": row["engine_version"],
                "converter": row["converter_version"],
            }
            if binding != expected_binding:
                _conflict()
            original, kind = restore_original(result, capsule)
            if kind != row["kind"] or digest(original) != row["source_sha256"]:
                _conflict()
            files.write(identifier, f"result-{result_hash}.{extension}", result)
            files.write(identifier, f"keys-{result_hash}.yaml", capsule)
            repo.confirmed(
                identifier,
                owner,
                token,
                str(job_id),
                row["revision"],
                decisions_sha256=row["decisions_sha256"],
                result_sha256=result_hash,
                engine_version=row["engine_version"],
                converter_version=row["converter_version"],
            )
    except OfficeConflictError, OfficeNotFoundError, RecoveryError, ValueError, KeyError, TypeError:
        repo.mark_failed(identifier, owner, token, "processing_failed")
    return repo.get(identifier, owner)


def state(owner: str, identifier: str) -> dict[str, Any]:
    row = reconcile(owner, identifier)
    files = office_store()
    output: dict[str, Any] = {
        "id": identifier,
        "kind": row["kind"],
        "state": row["state"],
        "revision": row["revision"],
        "expires_at": row["expires_at"].isoformat() if isinstance(row["expires_at"], datetime) else None,
        "error_code": row["error_code"],
        "error_detail": error_detail(row["error_code"]),
        "review": None,
        "decisions": [],
        "processing": None,
        "profile_snapshot": row["profile"],
        "processing_profile": row["processing_profile"],
    }
    if row["analysis_artifact"] and row["decisions_sha256"]:
        analysis = files.read(identifier, row["analysis_artifact"], limit=_MAX_ARTIFACT)
        decisions = files.read(identifier, f"decisions-{row['decisions_sha256']}.json", limit=MAX_DECISIONS)
        if digest(analysis) != row["analysis_sha256"] or digest(decisions) != row["decisions_sha256"]:
            _conflict()
        output["review"], output["decisions"] = json.loads(analysis), json.loads(decisions)
    job_id = row["confirm_job_id"] or row["review_job_id"]
    if job_id and row["state"] in {"queued", "processing", "read"}:
        with suppress(JobNotFoundError):
            job = job_repository().get(str(job_id), owner_sub=owner)
            output["processing"] = {
                "operation": "confirm" if row["confirm_job_id"] else "review",
                "phase": job.phase,
                "progress": job.progress,
            }
    return output


def edit(owner: str, identifier: str, revision: int, decisions: list[dict[str, Any]]) -> dict[str, Any]:
    repo, files = office_repository(), office_store()
    row = repo.get(identifier, owner)
    data = encoded(decisions)
    if len(data) > MAX_DECISIONS:
        msg = "decisions_too_large"
        raise ApiError(msg, "Слишком много решений.", status.HTTP_413_CONTENT_TOO_LARGE)
    decisions_hash = digest(data)
    files.write(identifier, f"decisions-{decisions_hash}.json", data)
    previous_job = row["confirm_job_id"]
    repo.edit(identifier, owner, revision, decisions_hash)
    if previous_job:
        with suppress(JobNotFoundError):
            job_repository().request_cancel(str(previous_job), owner_sub=owner)
    return state(owner, identifier)


def artifact(owner: str, identifier: str, kind: str) -> tuple[bytes, str]:
    repo, files = office_repository(), office_store()
    reconcile(owner, identifier)
    row = repo.download(
        identifier,
        owner,
        engine_version=engine_version(),
        converter_version=repo.get(identifier, owner)["converter_version"],
    )
    extension = _extension(row["kind"])
    result = files.read(identifier, f"result-{row['result_sha256']}.{extension}", limit=_MAX_ARTIFACT)
    capsule = files.read(identifier, f"keys-{row['result_sha256']}.yaml", limit=_MAX_ARTIFACT)
    original, source_kind = restore_original(result, capsule)
    if digest(result) != row["result_sha256"] or digest(original) != row["source_sha256"] or source_kind != row["kind"]:
        _conflict()
    # Re-check after file reads. An edit or deletion revokes the result.
    current = repo.download(
        identifier, owner, engine_version=engine_version(), converter_version=row["converter_version"]
    )
    if current["revision"] != row["revision"] or current["result_sha256"] != row["result_sha256"]:
        _conflict()
    if kind == "result":
        return result, extension
    if kind == "keys":
        return capsule, "yaml"
    if kind == "pair":
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w", zipfile.ZIP_STORED) as archive:
            archive.writestr(f"document-001.{extension}", result)
            archive.writestr("document-001.yaml", capsule)
        return output.getvalue(), "zip"
    raise OfficeNotFoundError


def delete(owner: str, identifier: str) -> None:
    repo = office_repository()
    row = repo.get(identifier, owner)
    repo.soft_delete(identifier, owner)
    for field in ("review_job_id", "confirm_job_id"):
        if row[field]:
            with suppress(JobNotFoundError):
                job_repository().request_cancel(str(row[field]), owner_sub=owner)
    office_store().delete(identifier)
