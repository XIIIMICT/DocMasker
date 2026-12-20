"""ZIP admission rejects unsafe paths, duplicates and incorrect signatures."""

import io
import stat
import zipfile

import pytest

from src.errors import ApiError
from src.office.batch import _inventory, _verify


def archive(entries) -> io.BytesIO:
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED) as output:
        for name, value in entries:
            output.writestr(name, value)
    result.seek(0)
    return result


@pytest.mark.parametrize("name", ["../test.docx", "/test.docx", "x\\test.docx", "C:test.docx", "a//b.docx"])
def test_rejects_unsafe_member_paths(name: str) -> None:
    raw = archive([(name.replace("\\", "/"), b"PK\x03\x04synthetic")]).getvalue()
    if "\\" in name:
        raw = raw.replace(name.replace("\\", "/").encode(), name.encode())
    with zipfile.ZipFile(io.BytesIO(raw)) as source, pytest.raises(ApiError, match="ZIP"):
        _inventory(source)


@pytest.mark.parametrize("names", [("A.docx", "a.docx"), ("е\u0308.docx", "ё.docx")])
def test_rejects_duplicate_normalized_names(names) -> None:
    with (
        zipfile.ZipFile(archive([(name, b"PK\x03\x04synthetic") for name in names])) as source,
        pytest.raises(ApiError, match="ZIP"),
    ):
        _inventory(source)


def test_rejects_symlink_nested_zip_and_wrong_content() -> None:
    link = zipfile.ZipInfo("test.docx")
    link.create_system = 3
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    for entries in [[(link, b"target")], [("nested.zip", b"anything")], [("test.docx", b"not an office file")]]:
        with zipfile.ZipFile(archive(entries)) as source, pytest.raises(ApiError, match="ZIP"):
            _verify(source, _inventory(source))


def test_inventory_reports_supported_and_skipped_members() -> None:
    with zipfile.ZipFile(archive([("word.docx", b"PK\x03\x04synthetic"), ("note.txt", b"text")])) as source:
        items = _inventory(source)
        _verify(source, items)
    assert [(item.kind, item.size) for item in items] == [("docx", 13), (None, 4)]
