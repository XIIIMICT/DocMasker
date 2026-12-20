"""Contextual policy refuses unreviewable payloads without disclosing input."""

import io
import json
import zipfile

import pytest
from rtf_fixtures import supported_docx

from src.masking.rtf_input import RtfInputError, RtfInputLimits, validate_rtf_input
from src.office.docx import OfficeContentError
from src.office.rtf import inventory, refuse_external_relationships


@pytest.mark.parametrize(
    "control", [rb"\widctlpar", rb"\hyphpar0", rb"\ai1", rb"\alang1033", rb"\ftnstart1", rb"\sectunlocked1"]
)
def test_layout_properties_are_contextual_and_do_not_emit_text(control):
    source = b"{\\rtf1 " + control + b" Visible}"
    validate_rtf_input(source)
    assert inventory(source).parts["body"].strip() == "Visible"
    with pytest.raises(RtfInputError):
        validate_rtf_input(b"{\\rtf1{\\fonttbl " + control + b"}Visible}")


def test_only_empty_starred_user_properties_are_admitted():
    source = rb"{\rtf1{\*\userprops }Visible}"
    validate_rtf_input(source)
    assert inventory(source).parts["body"].strip() == "Visible"


@pytest.mark.parametrize("payload", [b"PRIVATE", rb"\'41", rb"\u65?", rb"\propname PRIVATE", b"{}"])
def test_user_properties_cannot_hide_text_or_nested_groups(payload):
    with pytest.raises(RtfInputError):
        validate_rtf_input(b"{\\rtf1{\\*\\userprops " + payload + b"}Visible}")


@pytest.mark.parametrize("source", [rb"{\rtf1{\userprops}Visible}", rb"{\rtf1{\fonttbl{\*\userprops}}Visible}"])
def test_user_properties_require_the_document_starred_destination(source):
    with pytest.raises(RtfInputError):
        validate_rtf_input(source)


@pytest.mark.parametrize(
    "settings",
    [
        rb"\trackmoves1\trackformatting1\rsidroot1\insrsid2\sectrsid3",
        rb"{\*\rsidtbl\rsid1\rsid2}",
        rb"{\*\latentstyles\lsdlockeddef0\lsdqformatdef1{\lsdlockedexcept\lsdlocked0}}",
        rb"{\*\mmathPr\mbrkBin0\mdefJc1}",
        rb"{\ftnsep\chftnsep}{\aftnsepc\chftnsepc}",
    ],
)
def test_known_settings_never_become_body_text(settings):
    source = b"{\\rtf1 " + settings + b" Visible}"
    validate_rtf_input(source)
    assert inventory(source).parts["body"].strip() == "Visible"


@pytest.mark.parametrize(
    "payload",
    [
        rb"{\*\themedata 7B7D}",
        rb"{\*\colorschememapping 00}",
        rb"{\*\datastore SECRET}",
        rb"\revisions0",
        rb"\revised0",
        rb"\deleted",
        rb"\revauth1",
        rb"\revdttm2",
        rb"{\*\rsidtbl{\*\arbitrarysecret PRIVATE}}",
        rb"{\*\latentstyles PRIVATE}",
        rb"{\*\latentstyles{\u1040?}}",
        rb"{\ftnsep PRIVATE}",
        rb"{\ftnsep\u1040?}",
        rb"\chftnsep",
        rb"{\*\mmathPr{\author PRIVATE}}",
        rb"{\*\xmlnstbl PRIVATE}",
        rb"{\filetbl PRIVATE}",
        rb"\bin4 {}\\",
        rb"{\fonttbl{\f0{\*\datastore PRIVATE}}}",
    ],
)
def test_payload_refusal_is_structural_and_diagnostic_is_redacted(payload):
    with pytest.raises(RtfInputError) as raised:
        validate_rtf_input(b"{\\rtf1 " + payload + b"}")
    text = json.dumps(raised.value.diagnostic)
    assert "PRIVATE" not in text
    assert "arbitrarysecret" not in text
    assert "PRIVATE" not in str(raised.value)
    assert raised.value.http_status == 422


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        (rb"{\rtf1\uc0\u1044X}", "ДX"),
        (rb"{\rtf1\uc2\u1044??X}", "ДX"),
        (rb"{\rtf1\uc2\u1044\'3f\'3fX}", "ДX"),
        (rb"{\rtf1\uc1\u1044\tab X}", "ДX"),
        (rb"{\rtf1\uc2\u1044{X}Y}", "ДXY"),
        (rb"{\rtf1{\uc0\u1044}\uc2\u1044??}", "ДД"),
    ],
)
def test_unicode_fallback_has_group_and_lexical_boundaries(source, expected):
    assert inventory(source).parts["body"] == expected


def test_large_plain_run_does_not_consume_a_control_token_per_byte():
    validate_rtf_input(b"{\\rtf1 " + b"x" * 10000 + b"}", RtfInputLimits(max_tokens=10))


def test_unknown_first_word_never_escapes_via_unicode_or_starred_group():
    for payload in [rb"{\*\secretname}", rb"\uc1\u65\secretname", rb"{\*\rsidtbl\b1}"]:
        with pytest.raises(RtfInputError):
            validate_rtf_input(b"{\\rtf1 " + payload + b"}")


def test_external_relationship_barrier_precedes_normalization():
    source = supported_docx("Visible")
    result = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source)) as src, zipfile.ZipFile(result, "w") as dst:
        for name in src.namelist():
            data = src.read(name)
            if name == "word/_rels/document.xml.rels":
                data = data.replace(
                    b"</Relationships>",
                    b'<Relationship Id="synthetic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.invalid/synthetic" TargetMode="External"/></Relationships>',
                )
            dst.writestr(name, data)
    with pytest.raises(OfficeContentError, match="external_relationship"):
        refuse_external_relationships(result.getvalue())
    refuse_external_relationships(source)


def test_opaque_diagnostic_names_the_destination_without_reading_payload():
    from src.office.rtf_diagnostics import diagnose

    result = diagnose(rb"{\rtf1{\*\themedata PRIVATE-UNPARSED-INPUT}}")
    assert result["code"] == "rtf_opaque_payload"
    assert result["refusal"]["destination"] == "themedata"
    assert result["refusal"]["has_text_children"] is None
    assert "PRIVATE" not in json.dumps(result)
    assert diagnose(rb"{\rtf1 Visible}") == {"ok": True}


def test_conversion_profile_disables_link_updates_and_raw_output_is_scanned(tmp_path, monkeypatch):
    from pathlib import Path

    from src.office import rtf_native

    monkeypatch.setattr(rtf_native, "CONVERTER", Path(__file__))
    called = []

    def converter(source, destination, profile) -> None:
        assert source.read_bytes() == rb"{\rtf1 Visible}"
        settings = (profile / "user/registrymodifications.xcu").read_text()
        for property_name in ("MacroSecurityLevel", "DisableActiveContent", "BlockUntrustedRefererLinks"):
            assert property_name in settings
        assert "<value>true</value>" in settings
        called.append(True)
        destination.write_bytes(supported_docx("Visible"))

    monkeypatch.setattr(rtf_native, "convert_with_kit", converter)
    assert rtf_native._convert(rb"{\rtf1 Visible}", tmp_path)
    assert called == [True]


def test_unsafe_input_is_refused_before_any_converter_call(tmp_path, monkeypatch):
    from src.office import rtf_native

    def forbidden(*args: object) -> None:
        pytest.fail("converter must not run")

    monkeypatch.setattr(rtf_native, "convert_with_kit", forbidden)
    with pytest.raises(RtfInputError):
        rtf_native._convert(rb'{\rtf1{\field{\*\fldinst INCLUDEPICTURE "file:///synthetic.png"}}}', tmp_path)


def test_formatted_separator_is_inventoried_but_never_visible_body():
    parsed = inventory(rb"{\rtf1{\ftnsep\pard\plain\f0\fs20\chftnsep\par}Visible}")
    assert parsed.separators == {"ftnsep": 1}
    assert parsed.parts["body"] == "Visible"


@pytest.mark.parametrize("mode", ["usage", "unreadable", "accepted", "refused"])
def test_diagnostic_cli_never_prints_paths_or_input(tmp_path, monkeypatch, capsys, mode):
    from src.office import rtf_diagnostics

    path = tmp_path / "private-synthetic-file.rtf"
    if mode in {"accepted", "refused"}:
        path.write_bytes(rb"{\rtf1 Visible}" if mode == "accepted" else rb"{\rtf1{\*\themedata PRIVATE}}")
    monkeypatch.setattr(rtf_diagnostics.sys, "argv", ["diagnostic"] if mode == "usage" else ["diagnostic", str(path)])
    status = rtf_diagnostics.main()
    output = capsys.readouterr().out
    result = json.loads(output)
    assert "private-synthetic-file" not in output
    assert "PRIVATE" not in output
    assert status == (2 if mode in {"usage", "unreadable"} else 0)
    assert result["ok"] is (mode == "accepted")
