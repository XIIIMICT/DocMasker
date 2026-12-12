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
    with pytest.raises(OfficeContentError, match="unsupported_content"):
        review(normalize_docx(buffer.getvalue()), ["person"])
