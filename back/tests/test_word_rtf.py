"""Word 16 RTF default groups, code pages and deferred table descriptors."""

import hashlib

import pytest

from src.masking import rtf_input
from src.office import rtf, rtf_native
from src.office.docx import OfficeContentError


@pytest.mark.parametrize("name", [b"themedata", b"colorschememapping"])
def test_only_complete_reviewed_payload_is_removed(monkeypatch, name):
    payload = b"bounded-synthetic-default"
    monkeypatch.setitem(rtf_input._THEME, name, (hashlib.sha256(payload).hexdigest(),))
    group = rb"{\*" + bytes([92]) + name + b" " + payload.hex().encode() + b"}"
    data = rb"{\rtf1 One" + group + rb"Two{\*\datastore }}"
    assert rtf_input.prepared_rtf(data) == rb"{\rtf1 One{}Two{}}"
    assert rtf.inventory(data).parts["body"] == "OneTwo"
    for invalid in (group[:-2] + b"f}", group + group, group[:-1], b"{" + group + b"}"):
        assert not rtf_input.preflight_rtf(rb"{\rtf1 " + invalid + b"}").ok


@pytest.mark.parametrize(
    "group",
    [
        rb"{\*\themedata 504B0304}",
        rb"{\*\colorschememapping 3C00}",
        rb"{\*\datastore PRIVATE}",
        rb"{\*\datastore {\*\field X}}",
        rb"{\*\datastore }{\*\datastore }",
        rb"{\header{\*\datastore }}",
        rb"{\*\panose 02020603050405020304}",
        rb"{\fonttbl{\f0{\*\panose 0202}}}",
        rb"{\fonttbl{\f0{\*\panose 02020603050405020304X}}}",
        rb"{\*\xmlnstbl {\xmlns1 PRIVATE}}",
        rb"{\*\wgrffmtfilter 1234}",
        rb"{\*\pnseclvl1\pnucrm\pnstart1\pnindent720\pnhang {\pntxta PRIVATE}}",
        rb"{\*\latentstyles\lsdlockeddef0 PRIVATE}",
        rb"\grfdocevents1",
        rb"\saveinvalidxml1",
        rb"{\header\useltbaln}",
        rb"{\*\ts11\tsrowd}",
        rb"{\*\ftnsep\widctlpar PRIVATE}",
        rb"{\*\datastore }{\pict 1234}",
        rb"{\*\datastore }{\field{\*\fldinst LINK}}",
        rb"{\*\datastore }\revised",
        rb"{\*\datastore }\v PRIVATE",
    ],
)
def test_unrecognized_defaults_are_terminal_before_converter(group, tmp_path):
    with pytest.raises(rtf_input.RtfInputError) as caught:
        rtf_native._convert(rb"{\rtf1 " + group + b"Visible}", tmp_path)
    assert "PRIVATE" not in str(caught.value.diagnostic)
    assert not list(tmp_path.iterdir())


def test_default_groups_are_bounded_and_do_not_join_control_words():
    data = rb"{\rtf1\b{\*\wgrffmtfilter 2450}ody}"
    assert rtf_input.prepared_rtf(data) == rb"{\rtf1\b{}ody}"
    for limit in [rtf_input.RtfInputLimits(max_depth=1), rtf_input.RtfInputLimits(max_tokens=4)]:
        assert rtf_input.preflight_rtf(data, limit).reason == "too_large"


def test_word_font_switches_are_scoped():
    data = rb"{\rtf1\ansi\ansicpg1252{\fonttbl{\f1\fbiminor\fcharset204{\*\panose 02020603050405020304}Font;}{\f2\fcharset161 Greek;}}{\f1 \'c4{\f2 \'d9}\'c4}\'e9}"
    assert rtf.inventory(data).parts["body"] == "ДΩДé"
    with pytest.raises(OfficeContentError):
        rtf.inventory(data.replace(rb"\f2\fcharset161", rb"\f1\fcharset161"))


def test_word_settings_and_separator_keep_body_visible():
    data = (
        rb"{\rtf1\grfdocevents0\validatexml1{\colortbl\caccentone\ctint80;}"
        rb"{\stylesheet{\*\cs11\additive Normal;}{\*" + b"\r\n" + rb"\ts12\tsrowd Test;}}"
        rb"{\*\ftnsep\ql\widctlpar\wrapdefault\fcs1\chftnsep\par}"
        rb"\pard\aspalpha\aspnum\faauto\cgrid Visible}"
    )
    assert rtf.inventory(data).body_blocks == (("paragraph", ("Visible",)),)


def test_matching_tail_and_late_word_row_properties():
    data = rb"{\rtf1\trowd\cellx100\cellx200\intbl A\cell B\cell\trowd\irow0\cellx100\cellx200\row\intbl C\cell\cell\trowd\irow1\lastrow\cellx100\cellx200\row}"
    assert rtf.inventory(data).body_blocks == (("row", ("A", "B")), ("row", ("C", "")))


@pytest.mark.parametrize(
    "body",
    [
        rb"\trowd\cellx1 A\cell\trowd\cellx2\row",
        rb"\intbl A\cell\trowd\cellx1\cell\row",
        rb"\trowd\cellx1\trowd\cellx1\row",
        rb"\intbl A\cell\trowd\cellx1\trowd\cellx1\row",
        rb"\intbl A\cell\trowd\cellx\row",
        rb"\cellx5",
        rb"\intbl A\cell\row",
        rb"\intbl\clvmgf A\cell\trowd\cellx1\row",
    ],
)
def test_ambiguous_or_merged_table_stays_closed(body):
    with pytest.raises(OfficeContentError):
        rtf.inventory(rb"{\rtf1 " + body + b"}")


def test_word_page_grid_and_repeated_sections():
    defaults = rb"{\*\pnseclvl1\pnucrm\pnstart1\pnindent720\pnhang {\pntxta .}}"
    assert rtf_input.preflight_rtf(rb"{\rtf1\dghorigin1440" + defaults + b"Body}").ok
    assert not rtf_input.preflight_rtf(rb"{\rtf1\dghorigin-1 Body}").ok
    assert not rtf_input.preflight_rtf(rb"{\rtf1{\*\datastore ").ok
