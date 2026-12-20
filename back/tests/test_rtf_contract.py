"""Independent barriers and structural loss checks for the bounded RTF contract."""

import io
import json
from dataclasses import asdict

import pytest
from docx import Document
from rtf_fixtures import supported_docx

from src.masking.rtf_input import RtfInputLimits, preflight_rtf, scan_rtf_for_external_fields
from src.office.docx import normalize_docx
from src.office.rtf import inventory, verify_conversion_result


@pytest.mark.parametrize(
    ("instruction", "name"),
    [
        (rb'INCLUDETEXT "https://example.invalid/synthetic"', "INCLUDETEXT"),
        (rb"INCLUDE\'50ICTURE x", "INCLUDEPICTURE"),
        (rb"\uc1\u73?NCLUDETEXT x", "INCLUDETEXT"),
        (rb"LINK x", "LINK"),
        (rb"UNKNOWN_PRIVATE x", "UNKNOWN_FIELD"),
    ],
)
def test_field_barrier_decodes_only_the_instruction_enum(instruction, name):
    result = scan_rtf_for_external_fields(b"{\\rtf1{\\field{\\*\\fldinst " + instruction + b"}}}")
    assert result.complete
    assert result.findings[0].instruction == name
    assert "example.invalid" not in repr(result)
    assert "UNKNOWN_PRIVATE" not in repr(result)
    assert not preflight_rtf(b"{\\rtf1{\\field{\\*\\fldinst " + instruction + b"}}}").ok


@pytest.mark.parametrize(
    "source",
    [
        rb"{\rtf1 INCLUDETEXT}",
        rb"{\rtf1 \\field INCLUDEPICTURE}",
        b"{\\rtf1\\bin6 \\field}",
    ],
)
def test_field_scanner_distinguishes_text_and_binary_from_fields(source):
    result = scan_rtf_for_external_fields(source)
    assert result.complete
    assert result.findings == ()


@pytest.mark.parametrize(
    "source",
    [
        b"not rtf",
        rb"{\rtf1",
        rb"{\rtf1}extra",
        rb"{\rtf1\bin-1 x}",
        rb"{\rtf1\bin999 x}",
        rb"{\rtf1\fldinst X}",
        rb"{\rtf1\uc99}",
        rb"{\rtf1\u999999}",
        rb"{\rtf1\'zz}",
        rb"{\rtf1\!}",
    ],
)
def test_incomplete_scanner_never_claims_no_external_fields(source):
    assert not scan_rtf_for_external_fields(source).complete
    assert not preflight_rtf(source).ok
    assert preflight_rtf(source).diagnostics


def test_scanner_budgets_are_real():
    assert not scan_rtf_for_external_fields(rb"{\rtf1 Visible}", RtfInputLimits(max_bytes=8)).complete
    assert not scan_rtf_for_external_fields(rb"{\rtf1{{X}}}", RtfInputLimits(max_depth=2)).complete
    assert not scan_rtf_for_external_fields(rb"{\rtf1\plain X}", RtfInputLimits(max_tokens=2)).complete
    assert scan_rtf_for_external_fields(b"{\\rtf1 " + b"x" * 10000 + b"}", RtfInputLimits(max_tokens=10)).complete
    assert not scan_rtf_for_external_fields(b"{\\rtf1 " + rb"{\field}" * 21 + b"}").complete
    assert not scan_rtf_for_external_fields(b"{\\rtf1{\\field{\\fldinst " + b"x" * 1025 + b"}}}").complete


def docx(paragraphs=(), cells=None):
    document = Document(io.BytesIO(supported_docx("")))
    for text in paragraphs:
        document.add_paragraph(text)
    if cells is not None:
        row = document.add_table(rows=1, cols=len(cells)).rows[0]
        for cell, text in zip(row.cells, cells, strict=True):
            cell.text = text
    output = io.BytesIO()
    document.save(output)
    return normalize_docx(output.getvalue())


def test_verifier_preserves_paragraph_boundaries_despite_identical_flat_text():
    source = inventory(rb"{\rtf1 One\par Two}")
    good = verify_conversion_result(source, docx(["One", "Two"]))
    assert good.ok
    bad = verify_conversion_result(source, docx(["One Two"]))
    assert not bad.ok
    assert bad.reason == "text_loss"
    assert bad.missing_paragraphs


def test_verifier_detects_cell_shift_with_identical_flat_text_and_dimensions():
    source = inventory(rb"{\rtf1\trowd\cellx100\cellx200 12\cell 34\cell\row}")
    assert verify_conversion_result(source, docx(cells=["12", "34"])).ok
    result = verify_conversion_result(source, docx(cells=["12 34", ""]))
    assert not result.ok
    assert result.reason == "table_mismatch"
    assert result.redacted.has_table_mismatch


def test_metadata_diff_never_enters_repr_or_redacted_projection():
    source = inventory(rb"{\rtf1{\info{\author PRIVATE_AUTHOR_CANARY}}Visible}")
    result = verify_conversion_result(source, docx(["Visible"]))
    assert not result.ok
    assert result.reason == "metadata_mismatch"
    assert "creator" in result.metadata_diff
    assert "PRIVATE_AUTHOR_CANARY" not in repr(result)
    assert "PRIVATE_AUTHOR_CANARY" not in json.dumps(asdict(result.redacted))


def test_independent_field_barrier_survives_weakened_preflight(tmp_path, monkeypatch):
    from src.office import rtf_client
    from src.office.docx import OfficeContentError

    monkeypatch.setattr(rtf_client, "validate_rtf_input", lambda *_args: None)
    with pytest.raises(OfficeContentError, match="rtf_active_content"):
        rtf_client.convert_rtf(rb"{\rtf1{\field{\fldinst INCLUDETEXT x}}}")
    assert not (tmp_path / "source.rtf").exists()


def test_namespace_alias_link_is_detected_without_returning_values():
    import zipfile

    from src.office.docx import scan_docx_for_external_links

    result = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(supported_docx("Visible"))) as src, zipfile.ZipFile(result, "w") as dst:
        for name in src.namelist():
            value = src.read(name)
            if name == "word/document.xml":
                value = value.replace(
                    b"<w:body>",
                    b'<w:body xmlns:q="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:p q:link="PRIVATE_LINK_CANARY"/>',
                )
            dst.writestr(name, value)
    findings = scan_docx_for_external_links(result.getvalue())
    assert findings
    assert findings[0]["attribute"] == "relationship_link"
    assert "PRIVATE_LINK_CANARY" not in repr(findings)
    assert not scan_docx_for_external_links(supported_docx("Visible"))


def test_last_list_paragraph_does_not_need_a_trailing_par():
    assert inventory(rb"{\rtf1\ls1 Visible}").list_paragraphs == 1


def test_header_paragraph_merge_is_not_hidden_by_whitespace_normalization():
    document = Document(io.BytesIO(supported_docx("Visible")))
    document.sections[0].header.paragraphs[0].text = "One Two"
    output = io.BytesIO()
    document.save(output)
    source = inventory(rb"{\rtf1{\header One\par Two}Visible}")
    result = verify_conversion_result(source, normalize_docx(output.getvalue()))
    assert not result.ok
    assert result.reason == "header_footer_shift"
    assert result.header_footer_mismatch == ("header:default",)


def test_inline_line_break_is_not_a_new_paragraph():
    document = Document(io.BytesIO(supported_docx("")))
    paragraph = document.add_paragraph("One")
    paragraph.add_run().add_break()
    paragraph.add_run("Two")
    output = io.BytesIO()
    document.save(output)
    assert verify_conversion_result(inventory(rb"{\rtf1 One\line Two}"), normalize_docx(output.getvalue())).ok


@pytest.mark.parametrize("word", [b"AUTHOR", b"TITLE", b"Operator"])
def test_metadata_control_aliases_are_not_invented(word):
    assert not preflight_rtf(b"{\\rtf1{\\info{\\" + word + b" PRIVATE}}Visible}").ok


@pytest.mark.parametrize(("control", "tag"), [(rb"\_", "noBreakHyphen"), (rb"\-", "softHyphen")])
def test_special_hyphen_xml_preserves_the_source_character(control, tag):
    from docx.oxml import OxmlElement

    document = Document(io.BytesIO(supported_docx("")))
    paragraph = document.add_paragraph("One")
    paragraph.add_run()._r.append(OxmlElement("w:" + tag))
    paragraph.add_run("Two")
    output = io.BytesIO()
    document.save(output)
    assert verify_conversion_result(inventory(b"{\\rtf1 One" + control + b"Two}"), normalize_docx(output.getvalue())).ok
