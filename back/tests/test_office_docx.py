"""Synthetic strict-review, actual replacement and original-copy regressions."""

import hashlib
import io
import json
import uuid
import zipfile

import pytest
from docx import Document
from lxml import etree  # ty: ignore[missing-module-member]

from src.masking.mapping import parse_keys_yaml
from src.masking.ooxml.inventory import PR, R, W
from src.masking.rule_based import get_masker
from src.office.docx import (
    OfficeContentError,
    confirm,
    normalize_docx,
    review,
    scan_docx_for_external_links,
    verify_no_accepted_values,
)
from src.office.recovery import restore_original, seal_pair


def _save(document) -> bytes:
    stream = io.BytesIO()
    document.save(stream)
    return stream.getvalue()


def supported_docx(text="Учебный договор. Иван Петров.") -> bytes:
    document = Document()
    document.add_paragraph(text)
    document.core_properties.author = "Синтетический Автор"
    document.core_properties.last_modified_by = "Синтетический Редактор"
    return _save(document)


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
    assert restore_original(result, seal_pair(original, result, "docx")) == (original, "docx")
    assert binding["result_sha256"] == hashlib.sha256(result).hexdigest()
    assert parse_keys_yaml(mapping)["Физлица"] == ["Иван Петров"]
    assert binding["source_sha256"] == hashlib.sha256(normalized).hexdigest()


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
        review(normalize_docx(buffer.getvalue(), strip_unbound_xml=False), ["person"])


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
    assert restore_original(result, seal_pair(original, result, "docx")) == (original, "docx")
    assert binding["result_sha256"] == hashlib.sha256(result).hexdigest()
    assert parse_keys_yaml(mapping)["Физлица"] == ["Иван Петров"]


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


_CUSTOM_XML_MARKER = b"synthetic-private-xml-value"
_WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_DOC_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def _docx_with_custom_xml(dependency: str = "unbound") -> bytes:
    document = Document()
    document.add_paragraph().add_run("Иван Петров").bold = True
    document.add_table(rows=1, cols=2, style="Table Grid").rows[0].cells[0].text = "Учебная ячейка"
    document.sections[0].header.paragraphs[0].text = "Учебный колонтитул"
    original = io.BytesIO()
    document.save(original)
    result = io.BytesIO()
    with zipfile.ZipFile(original) as source, zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED) as target:
        relationships = etree.fromstring(source.read("word/_rels/document.xml.rels"))
        relation = next(item for item in relationships if item.get("Type", "").endswith("/customXml"))
        if dependency == "non_custom_relationship":
            relation.set("Type", f"{_DOC_REL_NS}/styles")
        for name in source.namelist():
            data = source.read(name)
            if name == "customXml/item1.xml":
                data = (
                    b'<sample><note private="' + _CUSTOM_XML_MARKER + b'">' + _CUSTOM_XML_MARKER + b"</note></sample>"
                )
            elif name == "word/_rels/document.xml.rels":
                data = etree.tostring(relationships)
            elif name == "word/document.xml" and dependency in {"data_binding", "relationship_id"}:
                root = etree.fromstring(data)
                body = root.find(f"{{{_WORD_NS}}}body")
                control = etree.Element(f"{{{_WORD_NS}}}sdt")
                body.insert(0, control)
                properties = etree.SubElement(control, f"{{{_WORD_NS}}}sdtPr")
                if dependency == "data_binding":
                    binding = etree.SubElement(properties, f"{{{_WORD_NS}}}dataBinding")
                    binding.set(f"{{{_WORD_NS}}}xpath", "/sample/note")
                else:
                    control.set(f"{{{_DOC_REL_NS}}}id", relation.get("Id"))
                etree.SubElement(control, f"{{{_WORD_NS}}}sdtContent")
                data = etree.tostring(root)
            target.writestr(name, data)
    return result.getvalue()


def test_drop_unbound_store_preserves_formatting() -> None:
    raw = _docx_with_custom_xml()
    source = normalize_docx(raw)
    payload = review(source, ["person"])
    assert [item["text"] for item in payload["proposals"]] == ["Иван Петров"]
    masked, _, _ = confirm(source, decisions(payload), ["person"], allow_no_matches=False)
    for artifact in (source, masked):
        with zipfile.ZipFile(io.BytesIO(artifact)) as archive:
            assert not any(name.startswith(("customXml/", "docProps/thumbnail.")) for name in archive.namelist())
            assert not any(_CUSTOM_XML_MARKER in archive.read(name) for name in archive.namelist())
            assert b"customXml" not in archive.read("word/_rels/document.xml.rels")
            assert b"customXml" not in archive.read("[Content_Types].xml")
    document = Document(io.BytesIO(masked))
    assert document.paragraphs[0].text == "[PERSON_1]"
    assert document.paragraphs[0].runs[0].bold is True
    style = document.tables[0].style
    assert style is not None
    assert style.name == "Table Grid"
    assert document.tables[0].cell(0, 0).text == "Учебная ячейка"
    assert document.sections[0].header.paragraphs[0].text == "Учебный колонтитул"


@pytest.mark.parametrize("dependency", ["data_binding", "relationship_id", "non_custom_relationship"])
def test_bound_custom_xml_is_rejected(dependency: str) -> None:
    with pytest.raises(OfficeContentError, match="docx_custom_xml"):
        normalize_docx(_docx_with_custom_xml(dependency))


def _manual(block: dict, start: int, end: int, *, label: str = "email") -> dict:
    return {
        "id": f"manual-{uuid.uuid4()}",
        "review_kind": "manual",
        "accepted": True,
        "label": label,
        "part": block["part"],
        "container_index": block["container_index"],
        "start": start,
        "end": end,
        "text": block["text"][start:end],
    }


def test_manual_range_includes_tab_and_preserves_surrounding_runs() -> None:
    doc = Document()
    p = doc.add_paragraph()
    p.add_run("🔎  ").bold = True
    p.add_run("ре\u0301").italic = True
    p.add_run("\t")
    p.add_run("метка. Текст")
    p.add_run("\nВторая строка")
    source = normalize_docx(_save(doc))
    block = review(source, ["email"])["blocks"][0]
    assert block["text"] == "🔎  ре\u0301\tметка. Текст\nВторая строка"
    valid = _manual(block, 3, 12)
    assert valid["text"] == "ре\u0301\tметка"
    out, keys, _ = confirm(source, [valid], ["email"], allow_no_matches=True)
    result = Document(io.BytesIO(out))
    assert result.paragraphs[0].text == "🔎  [EMAIL_1]. Текст\nВторая строка"
    assert result.paragraphs[0].runs[0].bold
    assert result.paragraphs[0].runs[1].italic
    assert parse_keys_yaml(keys)["Email"] == [valid["text"]]
    for wrong in (
        _manual(block, 3, 5),
        {**valid, "text": "wrong"},
        {**valid, "start": True},
        {**valid, "label": "person"},
        {**valid, "part": "word/footer1.xml"},
        {**valid, "mask_ranges": [{"start": 3, "end": 4}]},
    ):
        with pytest.raises(OfficeContentError, match="invalid_decisions"):
            confirm(source, [wrong], ["email"], allow_no_matches=True)
    with pytest.raises(OfficeContentError, match="overlapping_masks"):
        confirm(source, [valid, _manual(block, 7, 9)], ["email"], allow_no_matches=True)


def test_roles_repeated_values_and_automatic_location_authority() -> None:
    doc = Document()
    p = doc.add_paragraph()
    p.add_run("🧭\tuser@").bold = True
    p.add_run("example.org")
    doc.add_table(rows=1, cols=1).cell(0, 0).text = "user@example.org"
    doc.sections[0].header.paragraphs[0].text = "user@example.org"
    doc.sections[0].footer.paragraphs[0].text = "user@example.org"
    source = normalize_docx(_save(doc))
    payload = review(source, ["email"])
    cards = payload["proposals"]
    assert len(cards) == 4
    first = cards[0]
    assert first["start"] == 2
    assert len(first["node_ranges"]) == 2
    inputs = [{"id": item["id"], "accepted": True} for item in cards]
    result, keys, binding = confirm(source, inputs, ["email"], allow_no_matches=False)
    assert (
        binding["decisions_sha256"]
        == hashlib.sha256(
            json.dumps(inputs, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
        ).hexdigest()
    )
    assert parse_keys_yaml(keys)["Email"] == ["user@example.org"]
    masked = Document(io.BytesIO(result))
    assert masked.paragraphs[0].text == "🧭\t[EMAIL_1]"
    assert masked.tables[0].cell(0, 0).text == "[EMAIL_1]"
    assert masked.sections[0].header.paragraphs[0].text == "[EMAIL_1]"
    assert masked.sections[0].footer.paragraphs[0].text == "[EMAIL_1]"
    with pytest.raises(OfficeContentError, match="accepted_value_remains"):
        confirm(source, [*inputs[:-1], {**inputs[-1], "accepted": False}], ["email"], allow_no_matches=False)
    for wrong in ({"text": "other"}, {"label": "phone"}, {"start": 0}, {"mask_ranges": []}):
        with pytest.raises(OfficeContentError, match="invalid_decisions"):
            confirm(source, [{**inputs[0], **wrong}, *inputs[1:]], ["email"], allow_no_matches=False)


def test_money_table_precision_and_profile_selectivity() -> None:
    doc = Document()
    doc.add_paragraph("Сумма 12 345 руб. 67 коп.")
    table = doc.add_table(rows=2, cols=2)
    for i, (heading, value) in enumerate([("Артикул", "98765"), ("Цена, руб.", "6 543")]):
        table.cell(0, i).text = heading
        table.cell(1, i).text = value
    source = normalize_docx(_save(doc))
    assert not review(source, ["email"])["proposals"]
    payload = review(source, ["amount"])
    assert [item["text"] for item in payload["proposals"]] == ["12 345 руб. 67 коп.", "6 543"]
    out, _, _ = confirm(source, decisions(payload), ["amount"], allow_no_matches=False)
    result = Document(io.BytesIO(out))
    assert result.paragraphs[0].text == "Сумма [AMOUNT_1] руб. [AMOUNT_2] коп."
    assert result.tables[0].cell(1, 1).text == "[AMOUNT_3]"
    assert result.tables[0].cell(1, 0).text == "98765"


def test_money_range_offsets_are_absolute_across_windows() -> None:
    text = "Текст. " * 4000 + "Итого 150 000 руб."
    amounts = [item for item in get_masker().detect(text, include_amounts=True) if item.label == "amount"]
    assert len(amounts) == 1
    assert [text[start:end] for start, end in amounts[0].mask_ranges] == ["150 000"]


def _mutate(source: bytes, name: str, edit) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source)) as archive, zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as result:
        for entry in archive.namelist():
            content = archive.read(entry)
            if name == entry:
                root = etree.fromstring(content)
                edit(root)
                content = etree.tostring(root, encoding="utf-8")
            result.writestr(entry, content)
    return output.getvalue()


def _add_part(source: bytes, part: str, data: bytes) -> bytes:
    buffer = io.BytesIO(source)
    with zipfile.ZipFile(buffer, "a") as archive:
        archive.writestr(part, data)
    return buffer.getvalue()


@pytest.mark.parametrize(
    "kind", ["object", "drawing", "altChunk", "fldSimple", "fldData", "control", "dataBinding", "pict"]
)
def test_block_unchecked_word_elements(kind: str) -> None:
    source = normalize_docx(supported_docx())
    edited = _mutate(source, "word/document.xml", lambda root: etree.SubElement(root[0], f"{{{W}}}{kind}"))
    with pytest.raises(OfficeContentError, match=r"unsupported_content|docx_custom_xml"):
        review(edited, ["person"])


def test_wrong_mime_unknown_xml_and_malformed_package_fail_closed() -> None:
    source = normalize_docx(supported_docx())

    def macro(root) -> None:
        item = next(element for element in root if element.get("PartName") == "/word/document.xml")
        item.set("ContentType", "application/vnd.ms-word.document.macroEnabled.main+xml")

    with pytest.raises(OfficeContentError, match="unsupported_content"):
        normalize_docx(_mutate(source, "[Content_Types].xml", macro))
    for content in (
        b"invalid",
        _add_part(source, "word/active.bin", b"no executable content"),
        _add_part(source, "word/unknown.xml", b"<unknown>hidden</unknown>"),
        _add_part(source, "word/media/logo.png", b"unverifiable"),
        _mutate(source, "word/document.xml", lambda root: root[0].set("test", "unused")).replace(
            b"word/document.xml", b"word/document.xxx"
        ),
    ):
        with pytest.raises(OfficeContentError, match="unsupported_content"):
            review(content, ["person"])


@pytest.mark.parametrize("external", ["External", "external", "Internal"])
def test_block_external_relationships_even_if_mode_is_forged(external: str) -> None:
    source = normalize_docx(supported_docx())

    def change(root) -> None:
        etree.SubElement(
            root,
            f"{{{PR}}}Relationship",
            Id="outside",
            Type=f"{R}/hyperlink",
            Target="https://example.test/untrusted",
            TargetMode=external,
        )

    linked = _mutate(source, "word/_rels/document.xml.rels", change)
    if external != "Internal":
        assert scan_docx_for_external_links(linked) == ({"part_kind": "relationships", "attribute": "TargetMode"},)
    with pytest.raises(OfficeContentError, match="external_relationship"):
        review(linked, ["person"])


def test_xml_attribute_and_source_marker_residue_block_publication() -> None:
    source = normalize_docx(supported_docx())
    edited = _mutate(source, "word/styles.xml", lambda root: root[0].set("name", "Synthetic%20name"))
    with pytest.raises(OfficeContentError, match="accepted_value_remains"):
        verify_no_accepted_values(edited, [{"text": "Synthetic name"}])
    source = normalize_docx(supported_docx("mail@example.org\n[EMAIL_1]"))
    with pytest.raises(OfficeContentError, match="marker_collision"):
        confirm(source, decisions(review(source, ["email"])), ["email"], allow_no_matches=False)


def test_no_matches_keeps_visible_insertions_and_removes_authors_history_and_comments() -> None:
    doc = Document()
    p = doc.add_paragraph()
    run = p.add_run("Первый фрагмент. ")
    doc.add_comment(run, "Закрытое примечание", author="Редактор", initials="Р")
    doc.core_properties.author = "Синтетический автор"
    doc.core_properties.subject = "Закрытая тема"

    def history(root) -> None:
        paragraph = root.find(f".//{{{W}}}p")
        for kind, tag, text in (("del", "delText", "Закрытая правка"), ("ins", "t", "Дополнение.")):
            change = etree.SubElement(paragraph, f"{{{W}}}{kind}", {f"{{{W}}}author": "Скрытый редактор"})
            r = etree.SubElement(change, f"{{{W}}}r")
            etree.SubElement(r, f"{{{W}}}{tag}").text = text

    source = _mutate(normalize_docx(_save(doc)), "word/document.xml", history)
    payload = review(source, ["email"])
    assert [b["text"] for b in payload["blocks"]] == ["Первый фрагмент. Дополнение."]
    result, _, _ = confirm(source, [], ["email"], allow_no_matches=True)
    visible = Document(io.BytesIO(result))
    assert visible.paragraphs[0].text == "Первый фрагмент. Дополнение."
    assert not visible.core_properties.author
    assert not visible.core_properties.subject
    with zipfile.ZipFile(io.BytesIO(result)) as archive:
        assert not any("comments" in name for name in archive.namelist())
        assert b"comments" not in archive.read("word/_rels/document.xml.rels")
        assert b"comments" not in archive.read("[Content_Types].xml")
        document = archive.read("word/document.xml").decode()
        assert "commentReference" not in document
        assert "Закрытая правка" not in document
        assert "Скрытый редактор" not in document
        assert "w:ins" not in document


@pytest.mark.parametrize(
    ("cap", "value"), [("_MAX_REVIEW_BYTES", 128), ("_MAX_REVIEW_BYTES", 2400), ("_MAX_PROPOSALS", 1)]
)
def test_review_stops_before_materializing_excessive_proposals(
    monkeypatch: pytest.MonkeyPatch, cap: str, value: int
) -> None:
    source = normalize_docx(supported_docx("mail@example.org " * 25))
    monkeypatch.setattr(f"src.office.docx.{cap}", value)
    with pytest.raises(OfficeContentError, match="unreviewable_content"):
        review(source, ["email"])


def test_reject_unreviewable_word_text_in_a_style_part() -> None:
    source = normalize_docx(supported_docx())

    def hide(root) -> None:
        etree.SubElement(root, f"{{{W}}}t").text = "Вне абзаца"

    with pytest.raises(OfficeContentError, match="unreviewable_content"):
        review(_mutate(source, "word/styles.xml", hide), ["person"])


def test_merged_table_skips_ambiguous_monetary_headings() -> None:
    doc = Document()
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).merge(table.cell(0, 1)).text = "Цена, руб."
    table.cell(1, 0).text = "6 543"
    assert not review(normalize_docx(_save(doc)), ["amount"])["proposals"]


def test_nested_tables_do_not_infer_amounts_from_column_positions() -> None:
    doc = Document()
    outer = doc.add_table(rows=2, cols=1)
    outer.cell(0, 0).text = "Сумма, руб."
    outer.cell(1, 0).text = "6 543"
    inner = outer.cell(1, 0).add_table(rows=2, cols=1)
    inner.cell(0, 0).text = "Цена, руб."
    inner.cell(1, 0).text = "3 210"
    assert not review(normalize_docx(_save(doc)), ["amount"])["proposals"]
