"""Independent RTF inventories must survive encodings and refuse unsafe constructs."""

import io

import pytest
from docx import Document
from rtf_fixtures import supported_docx

from src.masking.rtf_input import RtfInputError
from src.office import rtf_client, rtf_native
from src.office.docx import OfficeContentError, normalize_docx
from src.office.libreoffice import ConverterError
from src.office.rtf import canonical, install_metadata, inventory, verify_conversion


def test_cp1251_with_info_header_footer_and_table():
    source = (
        r"{\rtf1\ansi\ansicpg1251 {\info{\author Учебный автор}{\operator Другой редактор}}{\header Заголовок}{\footer Подвал}Основной текст\par\trowd\cellx1000\cellx2000 Первая\cell Вторая\cell\row}"
    ).encode("cp1251")
    result = inventory(source)
    assert result.metadata == {"creator": "Учебный автор", "lastModifiedBy": "Другой редактор"}
    assert canonical(result.parts["body"]) == "Основной текст Первая Вторая"
    assert canonical(result.parts["header:1"]) == "Заголовок"
    assert canonical(result.parts["footer:1"]) == "Подвал"
    assert result.table_rows == [2]


def test_unicode_fallback_and_surrogate_pair():
    result = inventory(rb"{\rtf1\ansi\uc1 \u1044?\u1086?\u1075?\u1086?\u1074?\u1086?\u1088? \u-10179?\u-8704?}")
    assert canonical(result.parts["body"]) == "Договор 😀"


def test_escaped_cp1251_bytes_and_group_scoped_unicode_fallback():
    assert inventory(rb"{\rtf1\ansi\ansicpg1251 \'c4\'ee\'e3{\uc0\u1086}\'e2\'ee\'f0}").parts["body"] == "Договор"


@pytest.mark.parametrize(
    "control",
    [
        rb"\field INCLUDEPICTURE",
        rb"\pict data",
        rb"\object data",
        rb"\v hidden",
        rb"\revised edit",
        rb"\unknownsecret data",
        rb"{\*\unknown data}",
    ],
)
def test_unknown_or_hidden_content_is_not_silently_discarded(control):
    with pytest.raises((RtfInputError, OfficeContentError)):
        inventory(b"{\\rtf1 text " + control + b"}")


def test_metadata_injection_removes_converter_defaults_when_source_absent():
    from io import BytesIO

    from docx import Document

    result = install_metadata(supported_docx(), {"creator": "Контрольный автор", "lastModifiedBy": ""})
    core = Document(BytesIO(result)).core_properties
    assert core.author == "Контрольный автор"
    assert core.last_modified_by == ""
    absent = Document(BytesIO(install_metadata(supported_docx(), {}))).core_properties
    assert absent.author == absent.last_modified_by == ""


@pytest.mark.parametrize("separator", [b"\\\n", b"\\\r", b"\\\r\n"])
def test_apple_escaped_newlines_are_paragraphs(separator):
    parsed = inventory(b"{\\rtf1 One" + separator + b"Two}")
    assert canonical(parsed.parts["body"]) == "One Two"


@pytest.mark.parametrize(
    "control", [rb"\ansicpg932", rb"\sect", rb"\footnote x", rb"\company x", rb"\header A\header B"]
)
def test_ambiguous_codec_section_or_destination_refused(control):
    with pytest.raises((RtfInputError, OfficeContentError)):
        inventory(b"{\\rtf1 " + control + b"}")


@pytest.mark.parametrize("text", ["One", "Two", "One Two"])
def test_independent_inventory_detects_lost_or_added_text(text):
    expected = inventory(b"{\\rtf1 One}")
    candidate = normalize_docx(supported_docx(text))
    if text == "One":
        verify_conversion(expected, candidate)
    else:
        with pytest.raises(OfficeContentError, match="conversion_mismatch"):
            verify_conversion(expected, candidate)


def rendered_document(text="Body", *, headers=False, table=False):
    document = Document(io.BytesIO(normalize_docx(supported_docx(text))))
    if headers:
        document.settings.odd_and_even_pages_header_footer = True
        section = document.sections[0]
        section.different_first_page_header_footer = True
        section.header.paragraphs[0].text = "Odd"
        section.even_page_header.paragraphs[0].text = "Even"
        section.first_page_header.paragraphs[0].text = "First"
    if table:
        row = document.add_table(rows=1, cols=2).rows[0]
        row.cells[0].text, row.cells[1].text = "First", "Second"
    output = io.BytesIO()
    document.save(output)
    return normalize_docx(output.getvalue())


def test_independent_header_variant_binding_refuses_swapped_equal_inventory():
    expected = inventory(rb"{\rtf1 {\headerr Odd}{\headerl Even}{\headerf First}Body}")
    candidate = rendered_document(headers=True)
    verify_conversion(expected, candidate)
    document = Document(io.BytesIO(candidate))
    document.sections[0].even_page_header.paragraphs[0].text = "First"
    document.sections[0].first_page_header.paragraphs[0].text = "Even"
    output = io.BytesIO()
    document.save(output)
    with pytest.raises(OfficeContentError, match="conversion_mismatch"):
        verify_conversion(expected, output.getvalue())


def test_inventory_refuses_header_loss_table_shape_and_list_loss():
    cases = [
        (rb"{\rtf1 {\header Header}Body}", rendered_document()),
        (
            rb"{\rtf1 Body\par\trowd\cellx1000\cellx2000\cellx3000 First\cell Second\cell\cell\row}",
            rendered_document(table=True),
        ),
        (rb"{\rtf1\ls1 Body\par}", rendered_document()),
    ]
    for expected, candidate in cases:
        with pytest.raises(OfficeContentError, match="conversion_mismatch"):
            verify_conversion(inventory(expected), candidate)


def test_converter_once_and_source_metadata_remain_authoritative(tmp_path, monkeypatch):
    binary = tmp_path / "converter"
    binary.touch()
    monkeypatch.setattr(rtf_native, "CONVERTER", binary)
    calls = []

    def converter(source, destination, profile) -> None:
        calls.append(True)
        destination.write_bytes(rendered_document())

    monkeypatch.setattr(rtf_native, "convert_with_kit", converter)
    original = rb"{\rtf1 {\info{\author SourceAuthor}{\operator SourceEditor}}Body}"
    monkeypatch.setattr(rtf_client, "_exchange", lambda data, _: rtf_native._convert(data, tmp_path))
    result = rtf_client.convert_rtf(original)
    properties = Document(io.BytesIO(result)).core_properties
    assert properties.author == "SourceAuthor"
    assert properties.last_modified_by == "SourceEditor"
    assert len(calls) == 1


@pytest.mark.parametrize(
    "failure", ["missing_binary", "exception", "missing_result", "wrong_text", "symlink", "oversized"]
)
def test_converter_fault_never_exposes_partial_result(tmp_path, monkeypatch, failure):
    binary = tmp_path / "converter"
    if failure != "missing_binary":
        binary.touch()
    monkeypatch.setattr(rtf_native, "CONVERTER", binary)

    def converter(source, destination, profile) -> None:
        if failure == "exception":
            raise ConverterError
        if failure == "missing_result":
            return
        if failure == "symlink":
            destination.symlink_to(source)
        elif failure == "oversized":
            with destination.open("wb") as stream:
                stream.truncate(25 * 1024**2 + 1)
        else:
            destination.write_bytes(rendered_document("Other"))

    monkeypatch.setattr(rtf_native, "convert_with_kit", converter)
    if failure == "wrong_text":
        monkeypatch.setattr(rtf_client, "_exchange", lambda data, _: rtf_native._convert(data, tmp_path))
        with pytest.raises(OfficeContentError, match="conversion_mismatch"):
            rtf_client.convert_rtf(rb"{\rtf1 Body}")
    else:
        with pytest.raises((ValueError, OSError)):
            rtf_native._convert(rb"{\rtf1 Body}", tmp_path)
