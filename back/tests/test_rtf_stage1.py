"""Synthetic Word metadata, rejection and byte-exact recovery regressions."""

import io
import os
import zipfile

import pytest
from test_office_docx import decisions, supported_docx

from src.masking.rtf_input import RtfInputError, RtfInputLimits, prepare_document, prepared_rtf
from src.office import rtf
from src.office.docx import confirm, normalize_docx, review
from src.office.recovery import ServerKeys, restore_original, seal_original


def prop(kind: bytes = b"30", value: bytes = b"HiddenValue", name: bytes = b"HiddenName") -> bytes:
    return rb"{{\propname " + name + rb"}\proptype" + kind + rb"{\staticval " + value + b"}}"


def props(content: bytes) -> bytes:
    return rb"{\*\userprops " + content + b"}"


def source(group: bytes) -> bytes:
    return rb"{\rtf1\ansi\ansicpg1251 " + group + b"Visible}"


def test_review_and_confirmation_mask_all_custom_properties_and_restore_original():
    raw = source(props(prop() + prop(b"3", b"7392851", b"SecondName")))
    prepared = prepare_document(raw)
    assert prepared.properties[0].name == "HiddenName"
    assert prepared.properties[0].value == "HiddenValue"
    assert "Hidden" not in repr(prepared) + repr(prepared.properties)
    assert b"Hidden" not in prepared.data
    expected = rtf.inventory(raw)
    assert expected.metadata["description"] == "[RTF_PROPERTY_1] [RTF_PROPERTY_2]"
    doc = normalize_docx(rtf.install_metadata(supported_docx("Visible"), expected.metadata))
    rtf.verify_conversion(expected, doc)
    payload = review(doc, ["person"])
    result, mapping, binding = confirm(
        doc, decisions(payload), ["person"], allow_no_matches=True, converter=rtf.VERSION
    )
    keys = ServerKeys("local", {"local": os.urandom(32)})
    capsule = seal_original(raw, result, mapping, "rtf", keys, engine=binding["engine"], converter=binding["converter"])
    for blob in (doc, result):
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            parts = b"".join(archive.read(k) for k in archive.namelist())
            for token in [b"HiddenName", b"HiddenValue", b"SecondName", b"7392851"]:
                assert token not in parts
                assert token not in capsule
            assert (b"[RTF_PROPERTY_1]" in parts) == (blob == doc)
    assert restore_original(result, capsule, keys) == (raw, "rtf")


@pytest.mark.parametrize(
    ("kind", "value", "expected"),
    [
        (b"30", rb"\u1040?\'e1", "Аб"),
        (b"3", b"-42", "-42"),
        (b"5", b"12.5", "12.5"),
        (b"64", b"2024-02-29", "2024-02-29"),
        (b"11", b"true", "true"),
    ],
)
def test_static_scalar(kind, value, expected):
    assert prepare_document(source(props(prop(kind, value)))).properties[0].value == expected


@pytest.mark.parametrize("data", [b"<root/>", b"<datastore></datastore>", b"<root/>".hex().encode()])
def test_empty_xml_only(data):
    assert b"datastore" not in prepared_rtf(source(rb"{\*\datastore " + data + b"}"))


@pytest.mark.parametrize(
    "data",
    [
        b"<root>PRIVATE</root>",
        b"<PRIVATE/>",
        b'<root name="PRIVATE"/>',
        b"<root><child/></root>",
        b"<root>PRIVATE</root>".hex().encode(),
        b"<!DOCTYPE root><root/>",
        b"<root><!--PRIVATE--></root>",
        b"<root>",
        b"d0cf11e0a1b11ae1",
        b"<root>&amp;</root>",
    ],
)
def test_xml_or_storage_must_not_reach_converter(data, tmp_path):
    with pytest.raises(RtfInputError) as err:
        rtf.convert(source(rb"{\*\datastore " + data + b"}"), tmp_path)
    assert err.value.code == "rtf_opaque_payload"
    assert "PRIVATE" not in str(err.value.diagnostic)
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize(
    "group",
    [
        props(prop(b"99")),
        props(prop(b"3", b"2147483648")),
        props(prop(b"5", b"nan")),
        props(prop(b"11", b"2")),
        props(prop(b"64", b"2026-02-29")),
        props(prop(value=rb"\u32768?")),
        props(prop(value=rb"\'00")),
        props(prop(value=rb"\field ")),
        props(prop() + prop()),
        props(prop()[:-1] + rb"{\linkval PRIVATE}}"),
        props(prop()) + props(prop()),
        props(b"".join(prop(name=str(i).encode()) for i in range(65))),
        rb"{\object{\*\objdata 01}}",
        rb"{\*\macros PRIVATE}",
        rb"{\field{\*\fldinst INCLUDEPICTURE PRIVATE}}",
        rb"{\*\objlink PRIVATE}",
        rb"{\pict PRIVATE}",
        rb"{\annotation PRIVATE}",
        rb"{\upr{PRIVATE}{\*\ud Visible}}",
        rb"{\upr{AA}{\*\ud A}}",
        rb"{\upr{_}{\*\ud \u65 _}}",
        rb"{\upr{_}{\*\ud \u32768 _}}",
        rb"{\upr{_}{\*\ud \field _}}",
        rb"{\upr{_}{\*\ud \u1040 _}{PRIVATE}}",
        rb"{\info{\upr{\author _}{\*\ud\uc0{\title {\uc1\u1040 _}}}}}",
        rb"{\stylesheet{\upr{A}{\*\ud A}}}",
        rb"{\uc0{\upr{A}{\*\ud A}}}",
    ],
)
def test_no_partial_output(group, tmp_path):
    with pytest.raises(RtfInputError) as err:
        rtf.convert(source(group), tmp_path)
    assert "PRIVATE" not in repr(err.value.diagnostic)
    assert not list(tmp_path.iterdir())


def test_unicode_alternative_keeps_one_body_and_metadata_value():
    data = source(rb"{\info{\upr{\author _}{\*\ud\uc0{\author {\uc1\u1040 _}}}}}{\upr{A?}{\*\ud A\u1041 ?}}")
    result = rtf.inventory(data)
    assert result.parts["body"] == "AБVisible"
    assert result.metadata["creator"] == "А"


@pytest.mark.parametrize("group", [props(prop()), rb"{\upr{_}{\*\ud \u1040 _}}"])
def test_nested_limits_apply_before_normalization(group):
    for limits in (RtfInputLimits(max_depth=2), RtfInputLimits(max_tokens=10)):
        with pytest.raises(RtfInputError) as err:
            prepared_rtf(source(group), limits)
        assert err.value.http_status == 413
