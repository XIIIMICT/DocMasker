"""Synthetic strict-review, actual replacement and original-copy regressions."""

import io
import json
import zipfile

import pytest
from docx import Document
from lxml import etree  # ty: ignore[missing-module-member]

from src.office.docx import OfficeContentError, confirm, normalize_docx, review
from src.office.recovery import ServerKeys, restore_original, seal_original


def supported_docx(text="Учебный договор. Иван Петров."):
    document = Document()
    document.add_paragraph(text)
    document.core_properties.author = "Синтетический Автор"
    document.core_properties.last_modified_by = "Синтетический Редактор"
    source = io.BytesIO()
    document.save(source)
    result = io.BytesIO()
    with (
        zipfile.ZipFile(io.BytesIO(source.getvalue())) as archive,
        zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED) as target,
    ):
        for name in archive.namelist():
            if name.startswith("customXml/"):
                continue
            data = archive.read(name)
            if name.endswith(".rels") or name == "[Content_Types].xml":
                root = etree.fromstring(data)
                for element in list(root):
                    if "customXml" in (element.get("Target", "") + element.get("PartName", "")):
                        root.remove(element)
                data = etree.tostring(root)
            target.writestr(name, data)
    return result.getvalue()


def decisions(payload, accepted=True):
    return [dict(item, accepted=accepted) for item in payload["proposals"]]


def test_accepted_value_really_replaced_and_exact_original_restored():
    original = supported_docx()
    normalized = normalize_docx(original)
    payload = review(normalized, ["person"])
    assert payload["proposals"]
    result, mapping, binding = confirm(normalized, decisions(payload), ["person"], allow_no_matches=False)
    assert "Иван Петров" not in "\n".join(block["text"] for block in review(result, ["person"])["blocks"])
    assert Document(io.BytesIO(result)).core_properties.author != "Синтетический Автор"
    assert Document(io.BytesIO(result)).core_properties.last_modified_by != "Синтетический Редактор"
    keyring = ServerKeys("test", {"test": b"s" * 32})
    key = seal_original(
        original, result, mapping, "docx", keyring, engine=binding["engine"], converter=binding["converter"]
    )
    assert restore_original(result, key, keyring) == (original, "docx")
    assert json.loads(key)["mapping_yaml"] == mapping


@pytest.mark.parametrize("accepted", [None, "accepted", 1])
def test_ambiguous_decision_cannot_silently_leave_a_secret(accepted):
    source = normalize_docx(supported_docx())
    payload = review(source, ["person"])
    with pytest.raises(OfficeContentError, match="pending_decisions"):
        confirm(source, decisions(payload, accepted), ["person"], allow_no_matches=False)


def test_pending_and_no_match_require_different_explicit_confirmation():
    source = normalize_docx(supported_docx())
    with pytest.raises(OfficeContentError, match="pending_decisions"):
        confirm(source, [], ["person"], allow_no_matches=True)
    empty = normalize_docx(supported_docx("Учебный текст."))
    assert not review(empty, ["person"])["proposals"]
    with pytest.raises(OfficeContentError, match="no_matches_confirmation_required"):
        confirm(empty, [], ["person"], allow_no_matches=False)
    assert confirm(empty, [], ["person"], allow_no_matches=True)[0]


def test_unknown_custom_xml_is_not_silently_discarded():
    document = Document()
    buffer = io.BytesIO()
    document.save(buffer)
    with pytest.raises(OfficeContentError, match="docx_custom_xml"):
        review(normalize_docx(buffer.getvalue()), ["person"])


def paginated_docx(*, code="PAGE", cached="1", closing="end", in_footer=True):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    document = Document(io.BytesIO(supported_docx()))
    paragraph = document.sections[0].footer.paragraphs[0] if in_footer else document.add_paragraph()
    paragraph.add_run("Страница ")
    for tag, value in (("fldChar", "begin"), ("instrText", code), ("fldChar", "separate"), ("t", cached)):
        element = OxmlElement(f"w:{tag}")
        if tag == "fldChar":
            element.set(qn("w:fldCharType"), value)
        else:
            element.text = value
        paragraph.add_run()._r.append(element)
    if closing:
        marker = OxmlElement("w:fldChar")
        marker.set(qn("w:fldCharType"), closing)
        paragraph.add_run()._r.append(marker)
    result = io.BytesIO()
    document.save(result)
    return result.getvalue()


@pytest.mark.parametrize("code", [" PAGE ", "NUMPAGES", "NUMPAGES " + r"\* MERGEFORMAT"])
def test_native_docx_pagination_remains_live_and_original_is_byte_exact(code):
    original = paginated_docx(code=code)
    source = normalize_docx(original)
    with pytest.raises(OfficeContentError, match="unsupported_content"):
        review(source, ["person"])
    payload = review(source, ["person"], allow_page_fields=True)
    assert payload["proposals"]
    result, mapping, binding = confirm(
        source,
        decisions(payload),
        ["person"],
        allow_no_matches=False,
        allow_page_fields=True,
    )
    with zipfile.ZipFile(io.BytesIO(result)) as archive:
        footer = etree.fromstring(archive.read("word/footer1.xml"))
        assert footer.xpath("//*[local-name()='instrText']/text()") == [code]
        assert [
            m.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}fldCharType")
            for m in footer.xpath("//*[local-name()='fldChar']")
        ] == ["begin", "separate", "end"]
        assert "Иван Петров" not in archive.read("word/document.xml").decode()
    keyring = ServerKeys("test", {"test": b"s" * 32})
    key = seal_original(
        original,
        result,
        mapping,
        "docx",
        keyring,
        engine=binding["engine"],
        converter=binding["converter"],
    )
    assert restore_original(result, key, keyring) == (original, "docx")


@pytest.mark.parametrize(
    "options",
    [
        {"code": "AUTHOR"},
        {"code": "MERGEFIELD Example"},
        {"code": "PAGE other"},
        {"cached": "Скрытый текст"},
        {"closing": ""},
        {"closing": "begin"},
        {"in_footer": False},
    ],
)
def test_unapproved_word_fields_still_fail_closed(options):
    source = normalize_docx(paginated_docx(**options))
    with pytest.raises(OfficeContentError, match="unsupported_word_field"):
        review(source, ["person"], allow_page_fields=True)
    with pytest.raises(OfficeContentError, match="unsupported_word_field"):
        confirm(source, [], ["person"], allow_no_matches=True, allow_page_fields=True)
