from __future__ import annotations

"""Small synthetic ZIP tests. No real documents or active content."""
import io
import zipfile
from dataclasses import replace
from typing import TYPE_CHECKING

import pytest

from src.masking.batch_archive import (
    BatchArchiveError,
    BatchLimits,
    inspect_batch,
    stream_batch_entry,
)

if TYPE_CHECKING:
    from pathlib import Path


def _archive(path: Path, files: dict[str, bytes]) -> Path:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, value in files.items():
            archive.writestr(name, value)
    return path


def test_manifest_and_bounded_streaming(tmp_path: Path) -> None:
    data = b"synthetic document descriptor" * 8000
    path = _archive(tmp_path / "batch.zip", {"folder/one.docx": data, "two.rtf": b"rtf", "note.txt": b"txt"})
    manifest = inspect_batch(path)
    assert [(e.display_name, e.kind) for e in manifest] == [
        ("folder/one.docx", "docx"),
        ("two.rtf", "rtf"),
        ("note.txt", None),
    ]
    with io.BytesIO() as sink:
        assert stream_batch_entry(path, manifest[0], sink) == len(data)
        assert sink.getvalue() == data


def test_rejects_bad_archive_and_unsupported_only(tmp_path: Path) -> None:
    invalid = tmp_path / "bad.zip"
    invalid.write_bytes(b"not an archive")
    with pytest.raises(BatchArchiveError, match="invalid_batch_archive"):
        inspect_batch(invalid)
    path = _archive(tmp_path / "unsupported.zip", {"info.txt": b"read me"})
    with pytest.raises(BatchArchiveError, match="empty_supported_batch"):
        inspect_batch(path)


def test_all_resource_caps_use_independent_codes(tmp_path: Path) -> None:
    path = _archive(tmp_path / "caps.zip", {"one.docx": b"1" * 64, "two.rtf": b"2" * 64})
    for limits, code in (
        (BatchLimits(archive_bytes=32), "batch_archive_too_large"),
        (BatchLimits(entries=1), "batch_entry_count"),
        (BatchLimits(member_bytes=32), "batch_member_too_large"),
        (BatchLimits(expanded_bytes=80), "batch_expanded_too_large"),
    ):
        with pytest.raises(BatchArchiveError, match=code):
            inspect_batch(path, limits)


def test_rejects_ambiguous_names_and_tampered_selection(tmp_path: Path) -> None:
    ambiguous = _archive(tmp_path / "duplicate.zip", {"one.docx": b"one", "ONE.docx": b"two"})
    with pytest.raises(BatchArchiveError, match="duplicate_batch_path"):
        inspect_batch(ambiguous)
    path = _archive(tmp_path / "batch.zip", {"one.docx": b"one", "note.txt": b"note"})
    first, skipped = inspect_batch(path)
    with io.BytesIO() as sink:
        for entry in (replace(first, index=5), skipped):
            with pytest.raises(BatchArchiveError, match="invalid_batch_selection"):
                stream_batch_entry(path, entry, sink)
        assert not sink.getvalue()
