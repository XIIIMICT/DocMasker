from pathlib import Path

import pytest

from src.masking.rtf_input import RtfInputError, RtfInputLimits, validate_rtf_input, validate_rtf_input_path


@pytest.mark.parametrize(
    "source",
    [
        rb"{\rtf1\ansi Simple text.}",
        rb"{\rtf1\ansi\ansicpg1251 {\fonttbl{\f0\fswiss Arial;}}\f0 \'c8\'e2\'e0\'ed\par}",
        rb"{\rtf1\ansi\uc1\u1048?\u1074?\u1072?\u1085?\u-10179?\u-8704?\par}",
        rb"{\rtf1\ansi {\b Text} \{literal\}\\ \~\_}",
        rb"{\rtf1\ansi{\*\generator Synthetic;}{\header Header}\trowd\cellx100 Text\cell\row}",
        rb"{\rtf1\ansi\cocoartf2907\cocoatextscaling0\cocoaplatform0{\*\expandedcolortbl;;}\pardirnatural\partightenfactor0\uc0\u1058 }",
        b"{\\rtf1\\ansi Text}\t\r\n ",
    ],
)
def test_admits_bounded_common_rtf_without_converting(source: bytes) -> None:
    validate_rtf_input(source)


@pytest.mark.parametrize(
    "source",
    [
        b"",
        b"Not RTF",
        rb"{\rtf2\ansi Text}",
        rb"{\rtf1x}",
        rb"{\rtf1{\rtf1 Text}}",
        rb"{\rtf1\ansi Open",
        rb"{\rtf1\ansi Valid}{extra}",
        rb"{\rtf1\ansi Valid} extra",
        rb"{\rtf1\ansi Text \'z1}",
        rb"{\rtf1\ansi Text \!}",
        rb"{\rtf1\ansi Text",
        b"{\\rtf1\\ansi A\x00B}",
        rb"{\rtf1\ansi Text\*\generator Example;}",
    ],
)
def test_rejects_bad_envelope(source: bytes) -> None:
    with pytest.raises(RtfInputError) as raised:
        validate_rtf_input(source)
    assert raised.value.http_status == 415


@pytest.mark.parametrize(
    "control",
    [
        rb"{\object Placeholder}",
        rb"{\pict Placeholder}",
        rb"{\field Placeholder}",
        rb"{\bin0}",
        rb"{\v Placeholder{\field PRIVATE}}",
        rb"{\revised Placeholder}",
        rb"{\*\unknownentry Placeholder}",
        rb"{\*\fonttbl Placeholder}",
        rb"\uc99",
        rb"\u99999999?",
        rb"\u",
        rb"\u123456789012345?",
        rb"\aVeryLongUnfamiliarControlWordThatMustBeRejected",
    ],
)
def test_rejects_unsupported_controls_without_echoing_content(control: bytes) -> None:
    with pytest.raises(RtfInputError) as raised:
        validate_rtf_input(rb"{\rtf1\ansi " + control + b"}")
    assert raised.value.http_status == 422
    assert "Placeholder" not in str(raised.value)


@pytest.mark.parametrize(
    ("source", "limits"),
    [
        (rb"{\rtf1\ansi Text}", RtfInputLimits(max_bytes=8)),
        (rb"{\rtf1{{Text}}}", RtfInputLimits(max_depth=2)),
        (rb"{\rtf1\ansi\plain Text}", RtfInputLimits(max_tokens=2)),
    ],
)
def test_rejects_byte_depth_and_token_limits(source: bytes, limits: RtfInputLimits) -> None:
    with pytest.raises(RtfInputError) as raised:
        validate_rtf_input(source, limits)
    assert raised.value.http_status == 413


def test_reads_bounded_spool_path(tmp_path: Path) -> None:
    path = tmp_path / "synthetic.rtf"
    path.write_bytes(rb"{\rtf1\ansi Text}")
    validate_rtf_input_path(path)
    with pytest.raises(RtfInputError) as raised:
        validate_rtf_input_path(path, RtfInputLimits(max_bytes=8))
    assert raised.value.http_status == 413
