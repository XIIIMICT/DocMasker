"""Synthetic one-pass batch admission, Unicode paths and real inflation bounds."""

import io
import json
import stat
import struct
import zipfile
import zlib

import pytest

from src.masking.batch_archive import BatchArchiveError, BatchLimits
from src.office.batch import extract, name_of


def archive(items):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name, value in items:
            z.writestr(name, value)
    return out.getvalue()


def minimal_docx():
    return archive([("[Content_Types].xml", b"<Types/>"), ("word/document.xml", b"<document/>")])


def test_unicode_extra_cannot_hide_unsafe_raw_member_path():
    member = zipfile.ZipInfo("../unsafe.docx")
    raw = member.orig_filename.encode("cp437")
    payload = b"\x01" + struct.pack("<I", zlib.crc32(raw)) + b"safe.docx"
    member.extra = struct.pack("<HH", 0x7075, len(payload)) + payload
    with pytest.raises(BatchArchiveError, match="invalid_batch_path"):
        name_of(member)


def inspect(tmp_path, source, *, limits: BatchLimits | None = None):
    path = tmp_path / "input"
    path.write_bytes(source)
    extract(path, tmp_path, rtf_enabled=False, limits=limits or BatchLimits())
    return json.loads((tmp_path / "batch.json").read_bytes())["entries"]


def test_content_routing_corrupt_member_and_metadata_are_independent(tmp_path):
    result = inspect(
        tmp_path,
        archive(
            [
                ("actually-word.data", minimal_docx()),
                ("broken.docx", b"broken"),
                (".DS_Store", b"metadata"),
                ("__MACOSX/._file", b"metadata"),
                ("simple.rtf", b"{\\rtf1 text}"),
            ]
        ),
    )
    assert [entry["state"] for entry in result] == ["found", "skipped", "skipped", "skipped", "skipped"]
    assert result[0]["kind"] == "docx"
    assert (tmp_path / result[0]["artifact"]).read_bytes() == minimal_docx()
    assert result[-1]["reason"] == "format_disabled"


def test_cp866_windows_member_name(tmp_path):
    encoded = "смета.docx".encode("cp866")
    source = archive([("x" * len(encoded), minimal_docx())])
    source = source.replace(b"x" * len(encoded), encoded)
    assert inspect(tmp_path, source)[0]["filename"] == "смета.docx"


@pytest.mark.parametrize(
    "name", ["../word.docx", "/word.docx", "x\\word.docx", "C:word.docx", "x/../word.docx", "x//word.docx"]
)
def test_paths_refused(tmp_path, name):
    with pytest.raises(BatchArchiveError, match="invalid_batch_path"):
        inspect(tmp_path, archive([(name, minimal_docx())]))


@pytest.mark.parametrize("names", [("A.docx", "a.docx"), ("е\u0308.docx", "ё.docx")])
def test_unicode_and_case_duplicate_refused(tmp_path, names):
    with pytest.raises(BatchArchiveError, match="duplicate_batch_path"):
        inspect(tmp_path, archive([(name, minimal_docx()) for name in names]))


def test_symlink_refused(tmp_path):
    info = zipfile.ZipInfo("word.docx")
    info.create_system = 3
    info.external_attr = (stat.S_IFLNK | 0o777) << 16
    with pytest.raises(BatchArchiveError, match="invalid_batch_member"):
        inspect(tmp_path, archive([(info, b"target")]))


def test_nested_archive_refused(tmp_path):
    with pytest.raises(BatchArchiveError, match="nested_batch_archive"):
        inspect(tmp_path, archive([("nested.zip", archive([("a.txt", b"text")]))]))


@pytest.mark.parametrize(
    "limits",
    [
        BatchLimits(archive_bytes=10),
        BatchLimits(member_bytes=20),
        BatchLimits(expanded_bytes=30),
        BatchLimits(entries=1),
    ],
)
def test_real_limits_include_skipped_service_members(tmp_path, limits):
    with pytest.raises(BatchArchiveError):
        inspect(tmp_path, archive([(".DS_Store", b"x" * 50), ("file.docx", minimal_docx())]), limits=limits)


def test_damaged_crc_never_yields_success_manifest(tmp_path):
    source = bytearray(archive([("word.docx", minimal_docx())]))
    at = source.find(b"PK\x01\x02")
    source[at + 16] ^= 1
    with pytest.raises(BatchArchiveError, match="invalid_batch_archive"):
        inspect(tmp_path, bytes(source))
    assert not (tmp_path / "batch.json").exists()
