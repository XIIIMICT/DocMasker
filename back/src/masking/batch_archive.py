"""Read-only inventory and bounded streaming for a staged Word/RTF batch ZIP."""

from __future__ import annotations

import stat
import unicodedata
import zipfile
import zlib
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from typing import BinaryIO

_MIB = 1024 * 1024
_CHUNK = 64 * 1024
_METHODS = frozenset({zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED})


class BatchArchiveError(ValueError):
    """A safe, stable failure code; never contains an input path or filename."""


@dataclass(frozen=True, slots=True)
class BatchLimits:
    archive_bytes: int = 20 * _MIB
    expanded_bytes: int = 100 * _MIB
    member_bytes: int = 25 * _MIB
    entries: int = 20

    def __post_init__(self) -> None:
        if min(self.archive_bytes, self.expanded_bytes, self.member_bytes, self.entries) <= 0:
            raise ValueError("invalid_batch_limits")


@dataclass(frozen=True, slots=True)
class BatchEntry:
    index: int
    display_name: str
    size: int
    kind: Literal["docx", "rtf"] | None


def _member_name(info: zipfile.ZipInfo) -> str:
    name = unicodedata.normalize("NFC", info.orig_filename).rstrip("/")
    parts = name.split("/")
    if (
        not name
        or len(name.encode("utf-8")) > 512
        or any(p in {"", ".", ".."} for p in parts)
        or any(c in {"\\", ":"} or unicodedata.category(c).startswith("C") for c in name)
    ):
        raise BatchArchiveError("invalid_batch_path")
    file_type = stat.S_IFMT(info.external_attr >> 16)
    expected = stat.S_IFDIR if info.is_dir() else stat.S_IFREG
    if file_type not in {0, expected}:
        raise BatchArchiveError("invalid_batch_member")
    if info.flag_bits & 0x1 or info.compress_type not in _METHODS:
        raise BatchArchiveError("unsupported_batch_compression")
    return name


def _inspect(archive: zipfile.ZipFile, limits: BatchLimits) -> tuple[BatchEntry, ...]:
    members = archive.infolist()
    if not members or len(members) > limits.entries:
        raise BatchArchiveError("batch_entry_count")
    seen: set[str] = set()
    result: list[BatchEntry] = []
    total = 0
    for index, info in enumerate(members):
        name = _member_name(info)
        identity = name.casefold()
        if identity in seen:
            raise BatchArchiveError("duplicate_batch_path")
        seen.add(identity)
        if info.is_dir():
            if info.file_size:
                raise BatchArchiveError("invalid_batch_member")
            continue
        if info.file_size > limits.member_bytes:
            raise BatchArchiveError("batch_member_too_large")
        total += info.file_size
        if total > limits.expanded_bytes:
            raise BatchArchiveError("batch_expanded_too_large")
        ext = PurePosixPath(name).suffix.lower()
        kind: Literal["docx", "rtf"] | None = None
        if ext == ".docx":
            kind = "docx"
        elif ext == ".rtf":
            kind = "rtf"
        result.append(BatchEntry(index, name, info.file_size, kind))
    if not any(item.kind is not None for item in result):
        raise BatchArchiveError("empty_supported_batch")
    return tuple(result)


def _check_archive_size(path: Path, limits: BatchLimits) -> None:
    if path.stat().st_size > limits.archive_bytes:
        raise BatchArchiveError("batch_archive_too_large")


def inspect_batch(path: Path, limits: BatchLimits = BatchLimits()) -> tuple[BatchEntry, ...]:
    """Inventory a private, immutable staged upload. This does not parse documents."""
    _check_archive_size(path, limits)
    try:
        with zipfile.ZipFile(path) as archive:
            return _inspect(archive, limits)
    except zipfile.BadZipFile, UnicodeError, NotImplementedError, zlib.error:
        raise BatchArchiveError("invalid_batch_archive") from None


def stream_batch_entry(
    path: Path,
    entry: BatchEntry,
    target: BinaryIO,
    limits: BatchLimits = BatchLimits(),
) -> int:
    """
    Copy one selected member to a private scratch sink; the caller owns cleanup.

    The sink must not be published or used for review until this returns and
    the existing document/converter validation succeeds.
    """
    _check_archive_size(path, limits)
    try:
        with zipfile.ZipFile(path) as archive:
            if entry.kind is None or entry not in _inspect(archive, limits):
                raise BatchArchiveError("invalid_batch_selection")
            with archive.open(archive.infolist()[entry.index]) as member:
                total = 0
                while chunk := member.read(_CHUNK):
                    total += len(chunk)
                    if total > min(entry.size, limits.member_bytes):
                        raise BatchArchiveError("batch_member_too_large")
                    target.write(chunk)
                if total != entry.size:
                    raise BatchArchiveError("invalid_batch_member")
                return total
    except zipfile.BadZipFile, UnicodeError, NotImplementedError, zlib.error:
        raise BatchArchiveError("invalid_batch_archive") from None
