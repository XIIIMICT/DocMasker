"""Synthetic source/DOCX parity, privacy and exact recovery of complex RTF."""

import io
import os
import zipfile

import pytest
from docx import Document
from test_office_docx import decisions, supported_docx

from src.masking.rtf_input import RtfInputError, RtfInputLimits, prepared_rtf
from src.office import rtf
from src.office.docx import OfficeContentError, confirm, normalize_docx, review
from src.office.recovery import ServerKeys, restore_original, seal_original


def wrap(body):
    return rb"{\rtf1\ansi " + body + b"}"


horizontal = rb"\trowd\clmgf\cellx2000\clmrg\cellx4000\cellx6000\pard\intbl probe@example.org\cell\cell Tail\cell\row"
plain_row = rb"\trowd\cellx2000\cellx4000\cellx6000\pard\intbl Left\cell Middle\cell Right\cell\row"
vertical = rb"\trowd\clvmgf\cellx2000\cellx4000\pard\intbl probe@example.org\cell Tail\cell\row\trowd\clvmrg\cellx2000\cellx4000\pard\intbl\cell End\cell\row"
nested = rb"\trowd\cellx4000\cellx7000\pard\intbl\itap1 Outer\par\pard\intbl\itap2 probe@example.org\nestcell Nested\nestcell{\*\nesttableprops\trowd\itap2\cellx1800\cellx3600\nestrow}\pard\intbl\itap1 After\cell Final\cell\row"
cases = {"horizontal": wrap(horizontal + plain_row), "vertical": wrap(vertical), "nested": wrap(nested)}
hidden = rb"{\v HiddenCanary@example.org}{\webhidden WebCanary@example.org}"
rev = rb"\revisions {\revised\revauth1\revdttm12345 InsertCanary@example.org}{\deleted\revauth2\revdttm456 DeleteCanary@example.org}"
comment = rb"{\*\annotation CommentCanary@example.org}"
for k, d in [("hidden", hidden), ("revision", rev), ("comment", comment), ("combined", hidden + rev + comment)]:
    cases[k] = wrap(rb"probe@example.org\par " + d + rb"\par Public")
multi_row = nested.replace(
    rb"\pard\intbl\itap1 After",
    rb"\pard\intbl\itap2 Second\nestcell Third\nestcell{\*\nesttableprops\trowd\itap2\cellx1800\cellx3600\nestrow}\pard\intbl\itap1 After",
)
cases["multi"] = wrap(multi_row)
cases["toggle"] = wrap(
    rb"probe@example.org\par Before \v HiddenCanary@example.org\v0  and \webhidden1 WebCanary@example.org\webhidden0  After"
)


def equivalent_docx(kind, wrong=False):
    doc = Document(io.BytesIO(supported_docx("")))
    if kind == "horizontal":
        t = doc.add_table(rows=2, cols=3)
        if not wrong:
            t.cell(0, 0).merge(t.cell(0, 1))
        t.cell(0, 0).text = "probe@example.org"
        t.cell(0, 2).text = "Tail"
        for col, text in enumerate(("Left", "Middle", "Right")):
            t.cell(1, col).text = text
    elif kind == "vertical":
        t = doc.add_table(rows=2, cols=2)
        if not wrong:
            t.cell(0, 0).merge(t.cell(1, 0))
        t.cell(0, 0).text = "probe@example.org"
        t.cell(0, 1).text = "Tail"
        t.cell(1, 1).text = "End"
    elif kind in ("nested", "multi"):
        t = doc.add_table(rows=1, cols=2)
        c = t.cell(0, 0)
        c.text = "Outer probe@example.org" if wrong else "Outer"
        inner = c.add_table(rows=2 if kind == "multi" else 1, cols=2)
        inner.cell(0, 0).text = "" if wrong else "probe@example.org"
        inner.cell(0, 1).text = "Nested"
        if kind == "multi":
            inner.cell(1, 0).text = "Second"
            inner.cell(1, 1).text = "Third"
        c.paragraphs[-1].text = "After"
        t.cell(0, 1).text = "Final"
    else:
        for _, (text,) in rtf.inventory(cases[kind]).body_blocks:
            doc.add_paragraph(text)
    result = io.BytesIO()
    doc.save(result)
    return normalize_docx(result.getvalue())


@pytest.mark.parametrize("kind", cases)
def test_stage2_structural_parity_mask_and_byte_recovery(kind):
    raw = cases[kind]
    before = prepared_rtf(raw)
    assert b"Canary" not in before
    model = rtf.inventory(raw)
    if kind in {"horizontal", "vertical"}:
        cell = model.grid[0].cell
        assert cell is not None
        assert (cell.row_span, cell.column_span) == ((2, 1) if kind == "vertical" else (1, 2))
    if kind in {"nested", "multi"}:
        child = model.grid[-1].cell
        assert child is not None
        assert child.ancestors == ((0, 0, 0),)
    doc = equivalent_docx(kind)
    rtf.verify_conversion(model, doc)
    payload = review(doc, ["email"])
    assert payload["proposals"]
    result, mapping, binding = confirm(
        doc, decisions(payload), ["email"], allow_no_matches=False, converter=rtf.VERSION
    )
    for blob in (doc, result):
        with zipfile.ZipFile(io.BytesIO(blob)) as z:
            xml = b"".join(z.read(k) for k in z.namelist())
            assert b"Canary" not in xml
            if b"Canary" in raw:
                assert b"[RTF_" in xml
            if blob == result:
                assert b"probe@example.org" not in xml
    keys = ServerKeys("local", {"local": os.urandom(32)})
    capsule = seal_original(raw, result, mapping, "rtf", keys, engine=binding["engine"], converter=binding["converter"])
    assert b"Canary" not in capsule
    assert restore_original(result, capsule, keys) == (raw, "rtf")


@pytest.mark.parametrize("kind", ["horizontal", "vertical", "nested", "multi"])
def test_same_words_wrong_geometry_is_rejected(kind):
    source = rtf.inventory(cases[kind])
    result = rtf.verify_conversion_result(source, equivalent_docx(kind, wrong=True))
    assert not result.ok
    assert result.reason == "table_mismatch"


@pytest.mark.parametrize(
    "body",
    [
        horizontal.replace(rb"\cell\cell", rb"\cell Hidden\cell"),
        horizontal.replace(rb"\clmgf", b""),
        horizontal.replace(rb"\clmrg", b""),
        horizontal.replace(rb"\cellx4000", rb"\cellx1000"),
        horizontal.replace(rb"\clmgf", rb"\clmgf\clmrg"),
        vertical.split(rb"\row")[0] + rb"\row",
        vertical.replace(rb"\clvmgf", b""),
        vertical.replace(rb"\intbl\cell", rb"\intbl PRIVATE\cell"),
        nested.replace(rb"\itap2", rb"\itap3", 1),
        nested.replace(rb"\cellx1800", b""),
        nested.replace(rb"\nestcell", rb"\cell", 1),
        nested.replace(rb"\cellx1800", rb"\cellx3600"),
        nested.replace(rb"\itap2", rb"\itap1", 1),
        nested.replace(rb"\nestrow", rb"\field"),
        rb"{\v {\field PRIVATE}}",
        rb"{\*\annotation \fldinst PRIVATE}",
        rb"{\mstart PRIVATE}",
        rb"{\mstop PRIVATE}",
        rb"{\v\revauth1 PRIVATE}",
        rb"{\webhidden \object PRIVATE}",
        rb"{\v    }",
        rb"\revisions\deleted PRIVATE",
        rb"\revisions{\revised \bin1 x}",
        rb"{\revised PRIVATE}",
        rb"\revisions\revisions",
        rb"{\*\annotation {\object PRIVATE}}",
        rb"{\*\annotation \u65536?}",
        rb"{\v\revdttm23 PRIVATE}",
    ],
)
def test_fail_before_native_conversion(body, tmp_path):
    with pytest.raises((RtfInputError, OfficeContentError)) as caught:
        rtf.convert(wrap(body), tmp_path)
    assert "PRIVATE" not in str(caught.value)
    assert not list(tmp_path.iterdir())


def test_unicode_private_and_original_hidden_case_are_masked():
    assert prepared_rtf(wrap(rb"{\v Placeholder}")) == wrap(b"{[RTF_HIDDEN_1]}")
    assert prepared_rtf(wrap(rb"{\webhidden \u1040?\u1041?}")) == wrap(b"{[RTF_HIDDEN_1]}")
    with pytest.raises(RtfInputError):
        prepared_rtf(wrap(hidden), RtfInputLimits(max_tokens=12))


@pytest.mark.parametrize(
    "body",
    [
        rb"\v PRIVATE\webhidden0 ",
        rb"\webhidden PRIVATE\v0 ",
        rb"\v PRIVATE\v02 ",
        rb"\v \field PRIVATE\v0 ",
        rb"\v   \v0 ",
        rb"\v \bin2 xx\v0 ",
        rb"{\v PRIVATE{\*\annotation X}}",
        rb"{\*\annotation " + b"a" * 32768 + b"}",
    ],
)
def test_unverifiable_hidden_runs_do_not_escape(body):
    with pytest.raises(RtfInputError):
        prepared_rtf(wrap(body))


def test_inline_private_tokens_preserve_visible_boundaries():
    raw = wrap(rb"Left\v1 Hidden\v0  Middle\webhidden \u1040?\webhidden0  Right")
    assert rtf.inventory(raw).parts["body"] == "Left[RTF_HIDDEN_1] Middle[RTF_HIDDEN_2] Right"


@pytest.mark.parametrize(
    "xml",
    [
        "",
        "<tbl/><tbl/>",
        "<tbl><tr><tc/></tr></tbl>",
        "<tbl><tr><tc><tcPr><gridSpan val='bad'/></tcPr></tc></tr></tbl>",
        "<tbl><tr><tc><tcPr><gridSpan val='129'/></tcPr></tc></tr></tbl>",
        "<tbl><tr><tc><tcPr><vMerge val='invalid'/></tcPr></tc></tr></tbl>",
        "<tbl><tr><tc><tcPr/><tbl/></tc></tr></tbl>",
        "<tbl><tr><tc><tcPr/><tbl><tr><tc><tbl/></tc></tr></tbl></tc></tr></tbl>",
        "<tbl><tr><tc><tcPr/><tbl><tr><tc/></tr></tbl></tc></tr></tbl>",
        "<tbl><tr><tc><tcPr/></tc></tr></tbl>",
        "<tbl><tr/></tbl>",
    ],
)
def test_invalid_docx_structure_rejected(xml):
    from src.masking.ooxml.package import _secure_parse
    from src.office.rtf_tables import docx_grid

    ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    xml = xml.replace(" val=", " w:val=")
    body = _secure_parse(f'<body xmlns="{ns}" xmlns:w="{ns}">{xml}</body>'.encode())
    with pytest.raises(OfficeContentError):
        docx_grid(body, lambda _: "", rtf.canonical)
