"""One-pass batch ZIP inventory and real bounded extraction inside the sandbox."""

from __future__ import annotations

import io
import json
import stat
import struct
import unicodedata
import zipfile
import zlib
from pathlib import Path

from src.masking.batch_archive import BatchArchiveError, BatchLimits
from src.masking.xlsm_input import classify_excel_package

DEFAULT_LIMITS = BatchLimits()


def safe_name(name: str) -> str:
    name = unicodedata.normalize("NFC", name).rstrip("/")
    if (
        not name
        or len(name.encode()) > 512
        or any(part in {"", ".", ".."} for part in name.split("/"))
        or any(char in "\\:" or unicodedata.category(char).startswith("C") for char in name)
    ):
        msg = "invalid_batch_path"
        raise BatchArchiveError(msg)
    return name


def name_of(info: zipfile.ZipInfo) -> str:
    raw = info.orig_filename.encode("utf-8" if info.flag_bits & 0x800 else "cp437")
    name = safe_name(raw.decode("utf-8" if info.flag_bits & 0x800 else "cp866"))
    extra = info.extra
    while len(extra) >= 4:
        tag, size = struct.unpack_from("<HH", extra)
        field, extra = extra[4 : 4 + size], extra[4 + size :]
        if len(field) != size:
            msg = "invalid_batch_archive"
            raise BatchArchiveError(msg)
        if tag == 0x7075 and len(field) >= 5 and field[0] == 1:
            if struct.unpack_from("<I", field, 1)[0] != zlib.crc32(raw):
                msg = "invalid_batch_path"
                raise BatchArchiveError(msg)
            name = safe_name(field[5:].decode("utf-8"))
    return name


def document_kind(data: bytes) -> str | None:
    if data.lstrip().startswith(b"{\\rtf"):
        return "rtf"
    if not data.startswith(b"PK\x03\x04"):
        return None
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            names = archive.namelist()
            if len(names) > 10000:
                return None
            if "word/document.xml" in names and "[Content_Types].xml" in names and "xl/workbook.xml" not in names:
                return "docx"
            if "xl/workbook.xml" in names:
                return classify_excel_package(data, DEFAULT_LIMITS.member_bytes)
    except zipfile.BadZipFile, ValueError:
        return None
    msg = "nested_batch_archive"
    raise BatchArchiveError(msg)


def extract(
    source: Path,
    destination: Path,
    *,
    rtf_enabled: bool,
    xlsm_enabled: bool = False,
    limits: BatchLimits = DEFAULT_LIMITS,
) -> None:
    if source.stat().st_size > limits.archive_bytes:
        msg = "batch_archive_too_large"
        raise BatchArchiveError(msg)
    total, seen, entries = 0, set(), []
    try:
        with zipfile.ZipFile(source) as archive:
            members = archive.infolist()
            if not members or len(members) > limits.entries:
                msg = "batch_entry_count"
                raise BatchArchiveError(msg)
            for index, item in enumerate(members):
                name = name_of(item)
                if name.casefold() in seen:
                    msg = "duplicate_batch_path"
                    raise BatchArchiveError(msg)
                seen.add(name.casefold())
                file_type = stat.S_IFMT(item.external_attr >> 16)
                if (
                    file_type not in {0, stat.S_IFDIR if item.is_dir() else stat.S_IFREG}
                    or item.flag_bits & 1
                    or item.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}
                ):
                    msg = "invalid_batch_member"
                    raise BatchArchiveError(msg)
                if item.file_size > limits.member_bytes:
                    msg = "batch_member_too_large"
                    raise BatchArchiveError(msg)
                data = bytearray()
                with archive.open(item) as stream:
                    while chunk := stream.read(65536):
                        total += len(chunk)
                        data.extend(chunk)
                        if total > limits.expanded_bytes:
                            msg = "batch_expanded_too_large"
                            raise BatchArchiveError(msg)
                        if len(data) > limits.member_bytes:
                            msg = "batch_member_too_large"
                            raise BatchArchiveError(msg)
                if len(data) != item.file_size:
                    msg = "invalid_batch_member"
                    raise BatchArchiveError(msg)
                metadata = item.is_dir() or "__MACOSX" in name.split("/") or name.split("/")[-1] == ".DS_Store"
                kind = None if metadata else document_kind(bytes(data))
                disabled = (kind == "rtf" and not rtf_enabled) or (kind == "xlsm" and not xlsm_enabled)
                state = "skipped" if metadata or kind is None or disabled else "found"
                filename = f"entry-{index:03d}.input"
                entries.append(
                    {
                        "index": index,
                        "filename": name,
                        "bytes": len(data),
                        "kind": kind,
                        "state": state,
                        "artifact": filename if state == "found" else None,
                        "reason": "service_file"
                        if metadata
                        else "format_disabled"
                        if disabled
                        else "unsupported_document"
                        if kind is None
                        else None,
                    }
                )
                if state == "found":
                    (destination / filename).write_bytes(data)
    except zipfile.BadZipFile, UnicodeError, NotImplementedError, zlib.error, EOFError:
        msg = "invalid_batch_archive"
        raise BatchArchiveError(msg) from None
    (destination / "batch.json").write_text(json.dumps({"entries": entries}, ensure_ascii=False))
