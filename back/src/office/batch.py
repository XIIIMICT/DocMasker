"""Validate an Office ZIP and submit its files as separate owner-scoped reviews."""

import json
import stat
import unicodedata
import zipfile
import zlib
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Literal

from src.errors import ApiError
from src.jobs.repository import JobQueueFullError
from src.masking.profile_types import ProfileSnapshot, SnapshotRequest
from src.masking.profiles import snapshot
from src.masking.review_types import ReviewTypesError
from src.office import service
from src.office.rtf_wire import MAX_INPUT as MAX_RTF_INPUT

MAX_ARCHIVE = 20 * 1024**2
MAX_EXPANDED = 100 * 1024**2
MAX_MEMBER = 25 * 1024**2
MAX_ENTRIES = 20
CHUNK = 64 * 1024
Kind = Literal["docx", "rtf", "xlsx", "xlsm"]


@dataclass(frozen=True, slots=True)
class Entry:
    index: int
    name: str
    kind: Kind | None
    size: int


def _invalid() -> ApiError:
    return ApiError("invalid_batch_archive", "Не удалось прочитать ZIP. Проверьте состав и размер архива.", 422)


def _inventory(archive: zipfile.ZipFile) -> list[Entry]:
    members = archive.infolist()
    if not members or len(members) > MAX_ENTRIES:
        raise _invalid()
    seen: set[str] = set()
    entries: list[Entry] = []
    total = 0
    for index, info in enumerate(members):
        raw_name = unicodedata.normalize("NFC", info.orig_filename)
        name = raw_name.removesuffix("/") if info.is_dir() else raw_name
        parts = name.split("/")
        if (
            not name
            or len(name.encode("utf-8")) > 512
            or any(part in {"", ".", ".."} for part in parts)
            or any(char in {"\\", ":"} or unicodedata.category(char).startswith("C") for char in name)
            or name.casefold() in seen
        ):
            raise _invalid()
        seen.add(name.casefold())
        file_type = stat.S_IFMT(info.external_attr >> 16)
        if file_type not in {0, stat.S_IFDIR if info.is_dir() else stat.S_IFREG}:
            raise _invalid()
        if info.flag_bits & 1 or info.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}:
            raise _invalid()
        if info.is_dir():
            if info.file_size:
                raise _invalid()
            continue
        total += info.file_size
        if info.file_size > MAX_MEMBER or total > MAX_EXPANDED:
            raise _invalid()
        extension = PurePosixPath(name).suffix.lower()
        if extension == ".zip":
            raise _invalid()
        kind: Kind | None = None
        if extension in {".docx", ".rtf", ".xlsx", ".xlsm"}:
            kind = extension[1:]
        if kind == "rtf" and info.file_size > MAX_RTF_INPUT:
            raise _invalid()
        entries.append(Entry(index, name, kind, info.file_size))
    if not any(entry.kind for entry in entries):
        raise _invalid()
    return entries


def _verify(archive: zipfile.ZipFile, entries: list[Entry]) -> None:
    total = 0
    members = archive.infolist()
    for entry in entries:
        size = 0
        header = b""
        with archive.open(members[entry.index]) as stream:
            while chunk := stream.read(CHUNK):
                if len(header) < 8:
                    header = (header + chunk)[:8]
                size += len(chunk)
                total += len(chunk)
                if size > entry.size or size > MAX_MEMBER or total > MAX_EXPANDED:
                    raise _invalid()
        if size != entry.size:
            raise _invalid()
        if entry.kind == "rtf" and not header.startswith(b"{\\rtf"):
            raise _invalid()
        if entry.kind in {"docx", "xlsx", "xlsm"} and not header.startswith(b"PK\x03\x04"):
            raise _invalid()


def _excel_profile(profile: ProfileSnapshot) -> ProfileSnapshot:
    try:
        request = SnapshotRequest(
            format="xlsx",
            profile_id=profile.profile_id,
            profile_version=profile.profile_version,
            registry_version=profile.registry_version,
            attribute_ids=profile.attribute_ids,
        )
        return ProfileSnapshot.model_validate(snapshot(request))
    except ReviewTypesError as error:
        code = "invalid_profile"
        raise ApiError(code, "Профиль не подходит для файлов Excel в пакете.", 422) from error


def create(
    owner: str, path: Path, profile: ProfileSnapshot, processing_profile: str = "basic"
) -> list[dict[str, str | int | None]]:
    if path.stat().st_size > MAX_ARCHIVE:
        raise _invalid()
    from src.jobs.dependencies import artifact_store  # noqa: PLC0415
    from src.jobs.operations import JobExecutionError  # noqa: PLC0415
    from src.office.engine_client import execute  # noqa: PLC0415
    from src.processing_profiles import load, require  # noqa: PLC0415

    security = load(processing_profile)
    require(security.profile, "office")
    try:
        outputs = execute(
            artifact_store().root,
            path.read_bytes(),
            {"kind": "zip", "action": "inventory"},
            {},
            checkpoint=lambda: None,
            path=security.socket("office"),
        )
        manifest = json.loads(outputs.pop("batch-manifest.json"))
        if not isinstance(manifest, list) or not manifest or len(manifest) > MAX_ENTRIES:
            raise ValueError  # noqa: TRY301
        entries = []
        for item in manifest:
            if (
                not isinstance(item, dict)
                or set(item) != {"index", "name", "kind", "size"}
                or type(item["index"]) is not int
                or not 0 <= item["index"] < MAX_ENTRIES
                or not isinstance(item["name"], str)
                or item["kind"] not in {None, "docx", "rtf", "xlsx", "xlsm"}
                or type(item["size"]) is not int
                or not 0 <= item["size"] <= MAX_MEMBER
            ):
                raise ValueError  # noqa: TRY301
            entries.append(Entry(item["index"], item["name"], item["kind"], item["size"]))
        if len({entry.index for entry in entries}) != len(entries):
            raise ValueError  # noqa: TRY301
        excel_profile = _excel_profile(profile) if any(entry.kind in {"xlsx", "xlsm"} for entry in entries) else None
        results: list[dict[str, str | int | None]] = []
        for entry in entries:
            result: dict[str, str | int | None] = {
                "index": entry.index,
                "name": entry.name,
                "kind": entry.kind,
                "status": "skipped",
                "id": None,
                "detail": "Формат не поддерживается." if entry.kind is None else None,
            }
            if entry.kind:
                source = outputs.pop(f"batch-{entry.index:03d}.{entry.kind}")
                if len(source) != entry.size:
                    raise ValueError  # noqa: TRY301
                selection = excel_profile if entry.kind in {"xlsx", "xlsm"} else profile
                if selection is None:
                    raise ValueError  # noqa: TRY301
                try:
                    document = service.create(
                        owner,
                        entry.kind,
                        source,
                        selection,
                        entry.name,
                        processing_profile,
                        defer_handler=security.profile == "strict",
                    )
                    result.update(status="accepted", id=str(document["id"]))
                except JobQueueFullError:
                    result.update(status="error", detail="Очередь заполнена. Повторите загрузку этого файла позже.")
                except ApiError:
                    result.update(
                        status="error", detail="Не удалось начать обработку файла. Проверьте доступность обработчика."
                    )
                except Exception:  # noqa: BLE001 - individual failures never expose parser or database details
                    result.update(status="error", detail="Не удалось начать обработку файла.")
            results.append(result)
        if outputs:
            raise ValueError  # noqa: TRY301
        return results  # noqa: TRY300
    except JobExecutionError as error:
        if error.code == "native_unavailable":
            msg = "profile_unavailable"
            raise ApiError(msg, "Обработчик выбранного профиля защиты недоступен.", 503) from error
        raise _invalid() from None
    except OSError, ValueError, TypeError, KeyError, UnicodeError, NotImplementedError, zlib.error, RuntimeError:
        raise _invalid() from None
