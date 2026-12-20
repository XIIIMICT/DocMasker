"""Excel input classification and normalization use only inert synthetic packages."""

from __future__ import annotations

import zipfile
from io import BytesIO

import pytest
from openpyxl import Workbook, load_workbook

from src.masking.xlsm_input import (
    ExcelInputError,
    classify_excel_package,
    normalize_xlsm_to_xlsx,
)

_LIMIT = 4 * 1024 * 1024
_XLSX_CT = b"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
_XLSM_CT = b"application/vnd.ms-excel.sheet.macroEnabled.main+xml"
_VBA_CT = b'<Override PartName="/xl/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/>'
_VBA_REL = (
    b'<Relationship Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject"'
    b' Target="vbaProject.bin" Id="rId9000"/>'
)
_VBA_PART = "xl/vbaProject.bin"


def _sheet() -> dict[str, bytes]:
    book = Workbook()
    sheet = book.active
    assert sheet is not None
    sheet["A1"] = "Тестовое значение"
    sheet["A2"] = 23
    sheet["A2"].number_format = "0.00"
    sheet["A3"] = "=A2*2"
    source = BytesIO()
    book.save(source)
    with zipfile.ZipFile(source) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def _pack(parts: dict[str, bytes]) -> bytes:
    output = BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, part in parts.items():
            archive.writestr(name, part)
    return output.getvalue()


def _macro_parts(*, declared: bool = True, linked: bool = True) -> dict[str, bytes]:
    parts = _sheet()
    parts["[Content_Types].xml"] = parts["[Content_Types].xml"].replace(_XLSX_CT, _XLSM_CT)
    if declared:
        parts["[Content_Types].xml"] = parts["[Content_Types].xml"].replace(b"</Types>", _VBA_CT + b"</Types>")
    if linked:
        path = "xl/_rels/workbook.xml.rels"
        parts[path] = parts[path].replace(b"</Relationships>", _VBA_REL + b"</Relationships>")
    parts[_VBA_PART] = b"inert-marker-not-an-executable-project"
    return parts


def test_classification_is_from_the_main_ooxml_content_type() -> None:
    assert classify_excel_package(_pack(_sheet()), _LIMIT) == "xlsx"
    assert classify_excel_package(_pack(_macro_parts()), _LIMIT) == "xlsm"
    with pytest.raises(ExcelInputError, match="Ожидается исходная"):
        normalize_xlsm_to_xlsx(_pack(_sheet()), _LIMIT)


def test_xlsm_import_strips_opaque_project_and_preserves_known_workbook_parts() -> None:
    parts = _macro_parts()
    result = normalize_xlsm_to_xlsx(_pack(parts), _LIMIT)
    assert classify_excel_package(result, _LIMIT) == "xlsx"
    with zipfile.ZipFile(BytesIO(result)) as archive:
        assert _VBA_PART not in archive.namelist()
        assert _VBA_CT not in archive.read("[Content_Types].xml")
        assert _XLSM_CT not in archive.read("[Content_Types].xml")
        assert b"vbaProject" not in archive.read("xl/_rels/workbook.xml.rels")
        assert archive.read("xl/worksheets/sheet1.xml") == parts["xl/worksheets/sheet1.xml"]
    workbook = load_workbook(BytesIO(result))
    sheet = workbook.active
    assert sheet is not None
    assert sheet["A1"].value == "Тестовое значение"
    assert sheet["A2"].value == 23
    assert sheet["A2"].number_format == "0.00"
    assert sheet["A3"].value == "=A2*2"
    workbook.close()


def test_xlsm_workbook_without_macro_project_can_be_normalized() -> None:
    parts = _sheet()
    parts["[Content_Types].xml"] = parts["[Content_Types].xml"].replace(_XLSX_CT, _XLSM_CT)
    assert classify_excel_package(normalize_xlsm_to_xlsx(_pack(parts), _LIMIT), _LIMIT) == "xlsx"


@pytest.mark.parametrize("part", ["xl/embeddings/item.bin", "xl/macrosheets/sheet1.xml", "xl/activeX/activeX1.xml"])
def test_unknown_or_active_package_parts_are_not_carried_forward(part: str) -> None:
    parts = _macro_parts()
    parts[part] = b"inert"
    with pytest.raises(ExcelInputError, match="не поддерживает"):
        normalize_xlsm_to_xlsx(_pack(parts), _LIMIT)


@pytest.mark.parametrize(("declared", "linked"), [(False, True), (True, False)])
def test_orphan_or_undeclared_vba_projects_are_rejected(declared: bool, linked: bool) -> None:
    with pytest.raises(ExcelInputError, match="VBA"):
        normalize_xlsm_to_xlsx(_pack(_macro_parts(declared=declared, linked=linked)), _LIMIT)


def test_xlsx_with_vba_markers_is_rejected() -> None:
    parts = _macro_parts()
    parts["[Content_Types].xml"] = parts["[Content_Types].xml"].replace(_XLSM_CT, _XLSX_CT)
    with pytest.raises(ExcelInputError, match="активные компоненты"):
        classify_excel_package(_pack(parts), _LIMIT)


def test_missing_package_or_over_budget_is_rejected() -> None:
    contents = _pack(_sheet())
    with pytest.raises(ExcelInputError, match="Размер"):
        classify_excel_package(contents, len(contents) - 1)
    with pytest.raises(ExcelInputError, match="пакет"):
        classify_excel_package(b"not-an-archive", _LIMIT)
    with pytest.raises(ExcelInputError, match="OOXML"):
        classify_excel_package(_pack({"xl/workbook.bin": b"inert"}), _LIMIT)


@pytest.mark.parametrize("limit", ["_MAX_ENTRIES", "_MAX_METADATA_BYTES", "_MAX_EXPANDED_BYTES", "_MAX_PART_BYTES"])
def test_archive_limits_are_enforced_before_normalization(monkeypatch, limit):
    source = _pack(_macro_parts())
    monkeypatch.setattr(f"src.masking.xlsm_input.{limit}", 1)
    for operation in (classify_excel_package, normalize_xlsm_to_xlsx):
        with pytest.raises(ExcelInputError):
            operation(source, _LIMIT)


@pytest.mark.parametrize("part", ["XL/WORKBOOK.xml", "xl/../other.xml", "xl//other.xml", "/other.xml", r"xl\other.xml"])
def test_archive_member_aliases_are_rejected(part):
    # ZipFile normalizes backslashes on Windows while writing the fixture.
    source = _pack({**_sheet(), part: b"inert"})
    if "\\" in part:
        source = source.replace(b"xl/other.xml", part.encode())
    with pytest.raises(ExcelInputError, match="небезопасный"):
        classify_excel_package(source, _LIMIT)


def test_archive_boundary_is_checked_and_a_declared_comment_is_valid():
    source = _pack(_sheet())
    for data in (b"inert" + source, source + b"inert"):
        with pytest.raises(ExcelInputError, match="пакет"):
            classify_excel_package(data, _LIMIT)
    stream = BytesIO(source)
    with zipfile.ZipFile(stream, "a") as archive:
        archive.comment = b"comment"
    assert classify_excel_package(stream.getvalue(), _LIMIT) == "xlsx"
