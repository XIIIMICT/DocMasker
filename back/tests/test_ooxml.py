"""Synthetic OPC fixtures and coverage tests (Phase 5, §6.6).

Every required text-bearing part is built by hand with namespace URIs (including
a default-namespace variant and a custom-prefix variant), so the suite fails if
a supported part is silently skipped. No real PII is used.
"""

import io
import json
import zipfile
from typing import cast

import pytest

from src.masking.docx_service import (
    apply_docx_review_in_memory,
    locate_docx_review_selection,
    mask_docx_in_memory,
    review_docx_in_memory,
    search_docx_review_text,
    unmask_docx_in_memory,
)
from src.masking.mapping import MaskKeys, parse_keys_yaml, placeholders_from_document
from src.masking.ooxml.manifest import build_mask_manifest, validate_manifest
from src.masking.ooxml.package import OoxmlPackageError, build_inventory, transform_package
from src.masking.rule_based import RuleBasedMasker

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PR = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"
CP = "http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
DC = "http://purl.org/dc/elements/1.1/"
EP = "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"

_PERSON = "Иван Петров"
_EMAIL = "ivan@example.ru"


def _doc(prefix: str = "w", *, default_ns: bool = False) -> str:
    """Build a main document with every WordprocessingML container variant."""
    if default_ns:
        w = ""
        open_tag = f'<document xmlns="{W}" xmlns:a="{A}" xmlns:wp="{WP}">'
        t = "t"
        p = "p"
        r = "r"
        del_text = "delText"
        txbx = "txbxContent"
        sdt = "sdt"
    else:
        w = f"{prefix}:"
        open_tag = f'<{prefix}:document xmlns:{prefix}="{W}" xmlns:a="{A}" xmlns:wp="{WP}">'
        t = f"{prefix}:t"
        p = f"{prefix}:p"
        r = f"{prefix}:r"
        del_text = f"{prefix}:delText"
        txbx = f"{prefix}:txbxContent"
        sdt = f"{prefix}:sdt"
    body = f"<{p}><{r}><{t}>{_PERSON}</{t}></{r}></{p}>"
    # Tracked deletion (w:delText) still carries PII.
    deleted = f"<{p}><{w}del><{r}><{del_text}>{_EMAIL}</{del_text}></{r}></{w}del></{p}>"
    # Textbox (w:txbxContent) with nested paragraph and DrawingML text (a:t).
    textbox = (
        f"<{p}><{r}><{txbx}><{p}><{r}><{t}>{_PERSON}</{t}></{r}></{p}>"
        f"</{txbx}></{r}></{p}>"
        f"<{p}><{r}><a:t>{_EMAIL}</a:t></{r}></{p}>"
    )
    # Content control with a nested paragraph.
    control = f"<{sdt}><{p}><{r}><{t}>{_PERSON}</{t}></{r}></{p}></{sdt}>"
    # Alt-text attribute allowlist.
    alt = f'<{p}><{r}><wp:docPr descr="{_PERSON}" title="{_EMAIL}"/></{r}></{p}>'
    return f'<?xml version="1.0" encoding="UTF-8"?>{open_tag}{body}{deleted}{textbox}{control}{alt}</{w}document>'


def _simple_part(tag: str, uri: str, value: str, *, prefix: str = "w") -> str:
    return f'<?xml version="1.0"?><{prefix}:{tag} xmlns:{prefix}="{uri}"><{prefix}:p><{prefix}:r><{prefix}:t>{value}</{prefix}:t></{prefix}:r></{prefix}:p></{prefix}:{tag}>'


def _build_package(
    *,
    default_ns: bool = False,
    big_marker: bool = False,
    extra: dict[str, bytes] | None = None,
    core_xml: str | None = None,
) -> bytes:
    """Minimal but structurally valid OPC package with all required parts."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(
            "[Content_Types].xml",
            f'<Types xmlns="{CT}"><Default Extension="rels" '
            'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/word/document.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            "</Types>",
        )
        z.writestr(
            "_rels/.rels",
            f'<Relationships xmlns="{PR}"><Relationship Id="rId1" '
            f'Type="{R}/officeDocument" Target="word/document.xml"/></Relationships>',
        )
        z.writestr(
            "word/_rels/document.xml.rels",
            f'<Relationships xmlns="{PR}">'
            f'<Relationship Id="rId1" Type="{R}/footnotes" Target="footnotes.xml"/>'
            f'<Relationship Id="rId2" Type="{R}/endnotes" Target="endnotes.xml"/>'
            f'<Relationship Id="rId3" Type="{R}/comments" Target="comments.xml"/>'
            f'<Relationship Id="rId4" Type="{R}/header" Target="header1.xml"/>'
            f'<Relationship Id="rId5" Type="{R}/hyperlink" '
            f'Target="mailto:{_EMAIL}" TargetMode="External"/>'
            "</Relationships>",
        )
        doc = _doc(default_ns=default_ns)
        if big_marker:
            # A PII marker well beyond the old 64 KiB prefix scan.
            doc = doc.replace(
                f"<{('' if default_ns else 'w:')}t>{_EMAIL}</{('' if default_ns else 'w:')}t>",
                f"<{('' if default_ns else 'w:')}t>{'x' * 70000}{_EMAIL}</{('' if default_ns else 'w:')}t>",
                1,
            )
        z.writestr("word/document.xml", doc)
        z.writestr("word/footnotes.xml", _simple_part("footnotes", W, _PERSON))
        z.writestr("word/endnotes.xml", _simple_part("endnotes", W, _EMAIL))
        z.writestr("word/comments.xml", _simple_part("comments", W, _PERSON))
        z.writestr("word/header1.xml", _simple_part("hdr", W, _PERSON, prefix="w"))
        z.writestr(
            "docProps/core.xml",
            core_xml
            or (
                f'<cp:coreProperties xmlns:cp="{CP}" xmlns:dc="{DC}">'
                f"<dc:creator>{_PERSON}</dc:creator><dc:title>{_EMAIL}</dc:title>"
                "<cp:lastModifiedBy>Иван Петров</cp:lastModifiedBy></cp:coreProperties>"
            ),
        )
        z.writestr(
            "docProps/app.xml",
            f'<Properties xmlns="{EP}"><Company>{_PERSON}</Company><Manager>{_EMAIL}</Manager></Properties>',
        )
        # Unrelated binary entry must survive byte-for-byte.
        z.writestr("word/media/image1.png", b"\x89PNG\r\n\x1a\nFAKE")
        if extra:
            for name, payload in extra.items():
                z.writestr(name, payload)
    return buf.getvalue()


def _all_text(data: bytes) -> str:
    """Concatenate every text node and allowed attribute in the package."""
    from defusedxml import ElementTree as SafeET

    chunks: list[str] = []
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for name in z.namelist():
            if not name.endswith((".xml", ".rels")):
                continue
            root = SafeET.fromstring(z.read(name))
            for element in root.iter():
                if isinstance(element.tag, str) and element.text:
                    chunks.append(element.text)
                for attr in ("descr", "title", "Target"):
                    if element.get(attr):
                        chunks.append(element.get(attr) or "")
    return " ".join(chunks)


# --- §6.6 coverage -----------------------------------------------------------


def test_all_supported_parts_are_masked_and_restored() -> None:
    source = _build_package()
    masked, _entities, keys, coverage = mask_docx_in_memory(source)
    assert _PERSON not in _all_text(masked)
    assert _EMAIL not in _all_text(masked)
    assert "[PERSON_1]" in _all_text(masked)
    categories = set(coverage.processed_parts)
    assert {"main_document", "footnotes", "endnotes", "comments", "headers_footers"} <= categories, categories
    assert any(part.category in ("core_properties", "other") for part in coverage.processed)
    # Unrelated binary part survives byte-for-byte.
    with zipfile.ZipFile(io.BytesIO(source)) as a, zipfile.ZipFile(io.BytesIO(masked)) as b:
        assert a.read("word/media/image1.png") == b.read("word/media/image1.png")

    placeholders = placeholders_from_document(parse_keys_yaml(keys.to_yaml()))
    restored, unused, _coverage = unmask_docx_in_memory(masked, placeholders, keys_yaml=keys.to_yaml())
    assert unused == []
    assert _PERSON in _all_text(restored)
    assert _EMAIL in _all_text(restored)
    with zipfile.ZipFile(io.BytesIO(source)) as a, zipfile.ZipFile(io.BytesIO(restored)) as b:
        assert a.read("word/media/image1.png") == b.read("word/media/image1.png")


def test_default_namespace_is_processed_identically() -> None:
    source = _build_package(default_ns=True)
    masked, _entities, _keys, _coverage = mask_docx_in_memory(source)
    assert _PERSON not in _all_text(masked)
    assert _EMAIL not in _all_text(masked)


def test_marker_after_64kib_is_still_found() -> None:
    source = _build_package(big_marker=True)
    masked, _entities, _keys, _coverage = mask_docx_in_memory(source)
    assert _EMAIL not in _all_text(masked)
    assert "[EMAIL_1]" in _all_text(masked)


def test_metadata_fields_do_not_form_cross_field_entities() -> None:
    """Adjacent docProps values must not be concatenated into one fake person.

    Regression: dc:creator + cp:lastModifiedBy with the same FIO produced the
    key «Иван ПетровИван» because both standalone refs shared one container.
    """
    core = (
        f'<cp:coreProperties xmlns:cp="{CP}" xmlns:dc="{DC}">'
        f"<dc:creator>{_PERSON}</dc:creator>"
        f"<cp:lastModifiedBy>{_PERSON}</cp:lastModifiedBy>"
        "</cp:coreProperties>"
    )
    source = _build_package(core_xml=core)
    masked, _entities, keys, _coverage = mask_docx_in_memory(source)
    values = parse_keys_yaml(keys.to_yaml()).get("Физлица", [])
    assert values == [_PERSON]
    with zipfile.ZipFile(io.BytesIO(masked)) as z:
        masked_core = z.read("docProps/core.xml").decode("utf-8")
    assert _PERSON not in masked_core
    assert "[DOC_AUTHOR]" in masked_core
    assert "[DOC_LAST_MODIFIED_BY]" in masked_core

    restored, _unused, _coverage = unmask_docx_in_memory(
        masked, placeholders_from_document(parse_keys_yaml(keys.to_yaml())), keys_yaml=keys.to_yaml()
    )
    with zipfile.ZipFile(io.BytesIO(restored)) as z:
        restored_core = z.read("docProps/core.xml").decode("utf-8")
    assert restored_core.count(_PERSON) == 2


def test_relationship_target_and_metadata_are_masked() -> None:
    source = _build_package()
    masked, _entities, _keys, _coverage = mask_docx_in_memory(source)
    with zipfile.ZipFile(io.BytesIO(masked)) as z:
        rels = z.read("word/_rels/document.xml.rels").decode("utf-8")
        core = z.read("docProps/core.xml").decode("utf-8")
        app = z.read("docProps/app.xml").decode("utf-8")
    assert f"mailto:{_EMAIL}" not in rels
    assert _PERSON not in core
    assert _EMAIL not in core
    assert _PERSON not in app
    assert _EMAIL not in app


def test_review_proposal_has_structural_paragraph_and_text_node_ranges() -> None:
    source = _build_package()
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    entries["word/document.xml"] = entries["word/document.xml"].replace(
        f"<w:t>{_PERSON}</w:t>".encode(), "<w:t>Иван </w:t><w:t>Петров</w:t>".encode(), 1
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)

    proposals, _coverage = review_docx_in_memory(buffer.getvalue(), RuleBasedMasker.for_labels(["person"]))
    main = next(item for item in proposals if item["part"] == "word/document.xml" and item["paragraph_index"] == 0)
    assert main["text"] == _PERSON
    assert main["container_text"] == _PERSON
    assert main["node_ranges"] == [
        {"node_index": 0, "start": 0, "end": 5},
        {"node_index": 1, "start": 0, "end": 6},
    ]


def test_snils_review_proposal_preserves_invalid_checksum_status_and_locator() -> None:
    source = _build_package()
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    snils = "112-233-445 96"
    entries["word/document.xml"] = entries["word/document.xml"].replace(
        f"<w:t>{_PERSON}</w:t>".encode(), f"<w:t>{snils}</w:t>".encode(), 1
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)

    proposals, _coverage = review_docx_in_memory(buffer.getvalue(), RuleBasedMasker.for_labels(["snils"]))
    main = next(item for item in proposals if item["part"] == "word/document.xml")
    assert main["text"] == snils
    assert main["container_text"] == snils
    assert main["checksum_valid"] is False
    assert main["node_ranges"] == [{"node_index": 0, "start": 0, "end": len(snils)}]


@pytest.mark.parametrize("passport_runs", [("45 12 345678",), ("00-01", " № ", "000001")])
def test_passport_review_proposal_exposes_context_and_structural_locator(passport_runs: tuple[str, ...]) -> None:
    source = _build_package()
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    heading = "Паспорт РФ: "
    passport = "".join(passport_runs)
    runs = (heading + passport_runs[0], *passport_runs[1:])
    runs_xml = "".join(f'<w:r><w:t xml:space="preserve">{run}</w:t></w:r>' for run in runs)
    entries["word/document.xml"] = entries["word/document.xml"].replace(
        f"<w:r><w:t>{_PERSON}</w:t></w:r>".encode(), runs_xml.encode(), 1
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)

    source = buffer.getvalue()
    proposals, _coverage = review_docx_in_memory(source, RuleBasedMasker.for_labels(["passport_ru"]))
    main = next(item for item in proposals if item["part"] == "word/document.xml")
    container_text = heading + passport
    assert main["text"] == passport
    assert main["container_text"] == container_text
    assert main["context_found"] is True
    assert main["node_ranges"] == [
        {"node_index": index, "start": len(heading) if index == 0 else 0, "end": len(run)}
        for index, run in enumerate(runs)
    ]

    manual = locate_docx_review_selection(
        source,
        container_text=container_text,
        text=passport,
        start=len(heading),
        end=len(container_text),
        label="passport_ru",
    )
    searched = search_docx_review_text(source, text=passport, label="passport_ru")
    assert manual["context_found"] is True
    assert searched[0]["context_found"] is True

    masked, _entities, keys, _coverage = apply_docx_review_in_memory(source, [{**main, "accepted": True}])
    assert heading + "[PASSPORT_RU_1]" in _all_text(masked)
    placeholders = placeholders_from_document(parse_keys_yaml(keys.to_yaml()))
    assert placeholders == {"[PASSPORT_RU_1]": passport}
    restored, unused, _coverage = unmask_docx_in_memory(masked, placeholders, keys_yaml=keys.to_yaml())
    assert unused == []
    assert container_text in _all_text(restored)


def test_bank_details_review_proposal_exposes_subtype() -> None:
    source = _build_package()
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    entries["word/document.xml"] = entries["word/document.xml"].replace(
        f"<w:t>{_PERSON}</w:t>".encode(), "<w:t>БИК: 123456789</w:t>".encode(), 1
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)

    proposals, _coverage = review_docx_in_memory(buffer.getvalue(), RuleBasedMasker.for_labels(["bank_details"]))
    main = next(item for item in proposals if item["part"] == "word/document.xml")
    assert main["text"] == "123456789"
    assert main["label"] == "bank_details"
    assert main["detail_kind"] == "БИК"


def test_amount_review_masks_digits_and_words_reversibly_and_allows_equal_unaccepted_sum() -> None:
    source = _build_package()
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    paragraph = "Итого: 1 250 руб. (одна тысяча двести пятьдесят рублей)"
    second = "Аванс: 1 250 руб."
    entries["word/document.xml"] = (
        entries["word/document.xml"]
        .replace(f"<w:t>{_PERSON}</w:t>".encode(), f"<w:t>{paragraph}</w:t>".encode(), 1)
        .replace(
            b"</w:document>",
            f"<w:p><w:r><w:t>{second}</w:t></w:r></w:p></w:document>".encode(),
            1,
        )
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)

    source = buffer.getvalue()
    proposals, _coverage = review_docx_in_memory(source, RuleBasedMasker.for_labels(["amount"]), include_amounts=True)
    main = [item for item in proposals if item["part"] == "word/document.xml"]
    first_value = paragraph.removeprefix("Итого: ")
    assert [item["text"] for item in main] == [first_value, "1 250 руб."]
    assert len(cast("list[dict[str, int]]", main[0]["mask_ranges"])) == 2
    decision = {**main[0], "accepted": True}
    result, _entities, keys, _coverage = apply_docx_review_in_memory(source, [decision], MaskKeys())
    rendered = _all_text(result)
    assert "[AMOUNT_1]" in rendered
    assert first_value not in rendered
    assert second in rendered
    placeholders = placeholders_from_document(parse_keys_yaml(keys.to_yaml()))
    assert placeholders == {
        "[AMOUNT_1]": "1 250",
        "[AMOUNT_2]": "одна тысяча двести пятьдесят",
    }
    restored, unused, _coverage = unmask_docx_in_memory(result, placeholders, keys_yaml=keys.to_yaml())
    assert unused == []
    assert first_value in _all_text(restored)


def test_amount_review_uses_word_table_headers_and_warns_about_reconstruction() -> None:
    source = _build_package()
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    headers = ["Количество", "Цена за ед., руб.", "НДС, руб.", "Итого, руб."]
    values = ["2", "1 000", "400", "2 400"]

    def row(cells: list[str]) -> str:
        return "<w:tr>" + "".join(f"<w:tc><w:p><w:r><w:t>{cell}</w:t></w:r></w:p></w:tc>" for cell in cells) + "</w:tr>"

    table = "<w:tbl>" + row(headers) + row(values) + "</w:tbl>"
    entries["word/document.xml"] = entries["word/document.xml"].replace(
        b"</w:document>", f"{table}</w:document>".encode(), 1
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)

    proposals, _coverage = review_docx_in_memory(
        buffer.getvalue(), RuleBasedMasker.for_labels(["amount"]), include_amounts=True
    )
    table_amounts = [item for item in proposals if item["part"] == "word/document.xml"]
    assert [item["text"] for item in table_amounts] == ["1 000", "400", "2 400"]
    assert all("проверьте, можно ли восстановить сумму" in str(item["money_warning"]) for item in table_amounts)


def test_amount_review_rejects_ranges_that_would_leave_the_numeric_value_visible() -> None:
    source = _build_package()
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    entries["word/document.xml"] = entries["word/document.xml"].replace(
        f"<w:t>{_PERSON}</w:t>".encode(), "<w:t>Итого: 1 250 руб.</w:t>".encode(), 1
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)

    source = buffer.getvalue()
    proposals, _coverage = review_docx_in_memory(source, RuleBasedMasker.for_labels(["amount"]), include_amounts=True)
    target = next(item for item in proposals if item["part"] == "word/document.xml")
    target_end = cast("int", target["end"])
    decision = {
        **target,
        "accepted": True,
        "mask_ranges": [{"start": target_end - len("руб."), "end": target_end}],
    }
    with pytest.raises(ValueError, match="не соответствуют исходному предложению"):
        apply_docx_review_in_memory(source, [decision], MaskKeys())


def test_docx_review_separates_address_from_following_organization() -> None:
    source = _build_package()
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    paragraph_text = (
        "расположенный по адресу: Московская обл, р-н Клинский, АОЗТ «Нудольское», "
        "кадастровый номер: 50:03:0000000:343, категория: земли сельскохозяйственного назначения"
    )
    entries["word/document.xml"] = entries["word/document.xml"].replace(
        f"<w:t>{_PERSON}</w:t>".encode(), f"<w:t>{paragraph_text}</w:t>".encode(), 1
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)

    proposals, _coverage = review_docx_in_memory(
        buffer.getvalue(), RuleBasedMasker.for_labels(["address", "organization"])
    )
    spans = [
        (item["label"], item["text"])
        for item in proposals
        if item["part"] == "word/document.xml" and item["paragraph_index"] == 0
    ]
    assert spans == [
        ("address", "Московская обл, р-н Клинский"),
        ("organization", "АОЗТ «Нудольское»"),
    ]


def test_docx_review_keeps_registration_address_with_house_and_flat_as_one_span() -> None:
    source = _build_package()
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    address = "г. Москва, ул. Саратовская 12/2, д. 12/2, кв. 105"
    paragraph_text = f"адрес регистрации: {address}"
    entries["word/document.xml"] = entries["word/document.xml"].replace(
        f"<w:t>{_PERSON}</w:t>".encode(), f"<w:t>{paragraph_text}</w:t>".encode(), 1
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)

    proposals, _coverage = review_docx_in_memory(buffer.getvalue(), RuleBasedMasker.for_labels(["address"]))
    main = next(item for item in proposals if item["part"] == "word/document.xml" and item["paragraph_index"] == 0)
    start = len("адрес регистрации: ")
    assert main["text"] == address
    assert main["container_text"] == paragraph_text
    assert main["node_ranges"] == [{"node_index": 0, "start": start, "end": start + len(address)}]


def test_manual_review_selection_resolves_exact_paragraph_and_text_nodes() -> None:
    source = _build_package()
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    entries["word/document.xml"] = entries["word/document.xml"].replace(
        f"<w:t>{_PERSON}</w:t>".encode(), "<w:t>Коммерческая тайна</w:t>".encode(), 1
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)

    container_text = "Коммерческая тайна"
    start = container_text.index("тайна")
    candidate = locate_docx_review_selection(
        buffer.getvalue(),
        container_text=container_text,
        text="тайна",
        start=start,
        end=start + len("тайна"),
        label="person",
    )

    assert candidate["part"] == "word/document.xml"
    assert candidate["paragraph_index"] == 0
    assert candidate["text"] == "тайна"
    assert candidate["node_ranges"] == [{"node_index": 0, "start": start, "end": start + 5}]


def test_review_search_finds_casefolded_occurrences_across_split_text_nodes() -> None:
    with zipfile.ZipFile(io.BytesIO(_build_package())) as source:
        entries = {name: source.read(name) for name in source.namelist()}
    document = entries["word/document.xml"].decode()
    document = document.replace(
        f"<w:p><w:r><w:t>{_PERSON}</w:t></w:r></w:p>",
        "<w:p><w:r><w:t>Каштанов</w:t></w:r></w:p>"
        "<w:p><w:r><w:t>КАШТАНОВ</w:t></w:r></w:p>"
        "<w:p><w:r><w:t>КаШт</w:t></w:r><w:r><w:t>аНоВ</w:t></w:r></w:p>",
        1,
    )
    entries["word/document.xml"] = document.encode()
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)

    results = search_docx_review_text(buffer.getvalue(), text="каштанов", label="person")

    assert [item["text"] for item in results] == ["Каштанов", "КАШТАНОВ", "КаШтаНоВ"]
    assert [item["paragraph_index"] for item in results] == [0, 1, 2]
    assert results[2]["node_ranges"] == [
        {"node_index": 0, "start": 0, "end": 4},
        {"node_index": 1, "start": 0, "end": 4},
    ]


def test_review_applies_only_accepted_spans_and_cleans_revision_history() -> None:
    source = _build_package()
    proposals, _coverage = review_docx_in_memory(source, RuleBasedMasker.for_labels(["person"]))
    target = next(item for item in proposals if item["part"] == "word/document.xml" and item["paragraph_index"] == 0)
    decision = {
        "id": target["id"],
        "part": target["part"],
        "container_index": target["container_index"],
        "label": target["label"],
        "text": target["text"],
        "start": target["start"],
        "end": target["end"],
        "accepted": True,
    }
    result, _entities, keys, _coverage = apply_docx_review_in_memory(source, [decision], MaskKeys())
    all_text = _all_text(result)
    assert "[PERSON_1]" in all_text
    assert keys.to_yaml().count(_PERSON) == 1
    with zipfile.ZipFile(io.BytesIO(result)) as archive:
        assert "word/comments.xml" not in archive.namelist()
        document = archive.read("word/document.xml")
        assert b"<w:del>" not in document
        assert _PERSON.encode() not in archive.read("docProps/core.xml")
        assert _EMAIL.encode() not in archive.read("docProps/app.xml")


def test_review_rejects_a_stale_or_tampered_range() -> None:
    source = _build_package()
    proposals, _coverage = review_docx_in_memory(source, RuleBasedMasker.for_labels(["person"]))
    target = next(item for item in proposals if item["part"] == "word/document.xml" and item["paragraph_index"] == 0)
    decision = {
        "id": target["id"],
        "part": target["part"],
        "container_index": target["container_index"],
        "label": target["label"],
        "text": "other value",
        "start": target["start"],
        "end": target["end"],
        "accepted": True,
    }
    with pytest.raises(ValueError, match="изменился относительно исходного документа"):
        apply_docx_review_in_memory(source, [decision], MaskKeys())


def test_shared_part_is_processed_exactly_once() -> None:
    source = _build_package()
    parts, _coverage = build_inventory(source)
    names = [part.name for part in parts]
    assert len(names) == len(set(names))
    assert names.count("word/header1.xml") == 1


def test_malformed_xml_is_rejected() -> None:
    from src.masking.mapping import MaskKeys

    source = _build_package(extra={"word/broken.xml": b"<not-closed"})
    with pytest.raises(OoxmlPackageError):
        transform_package(source, mode="mask", masker=RuleBasedMasker(), keys=MaskKeys())


def test_embedded_binary_object_is_rejected() -> None:
    from src.masking.mapping import MaskKeys

    source = _build_package(extra={"word/embeddings/oleObject1.bin": b"\x00\x01"})
    with pytest.raises(OoxmlPackageError, match="неподдерживаемое"):
        transform_package(source, mode="mask", masker=RuleBasedMasker(), keys=MaskKeys())


# --- §7 manifest contract ----------------------------------------------------


def test_manifest_validation_rejects_bad_schema() -> None:
    good = build_mask_manifest(
        source_bytes=b"x",
        document_name="a.docx",
        keys_name="a.yaml",
        entities=[{"label": "person", "text": _PERSON, "start": 0, "end": 11, "score": 1.0}],
        coverage={
            "processed_parts": [],
            "unprocessed_text_parts": [],
            "rejected_parts": [],
            "raster_image_ocr": "not_performed",
        },
        cache_hit=False,
        namespace_version=1,
        masking_ruleset_version=1,
        exception_config_digest="digest",
    )
    assert validate_manifest(good, "mask_file")["schema_version"] == 1
    with pytest.raises(TypeError):
        validate_manifest("not-a-dict", "mask_file")
    with pytest.raises(ValueError, match="версия"):
        validate_manifest({}, "mask_file")
    with pytest.raises(ValueError, match="версия"):
        validate_manifest({**good, "schema_version": 99}, "mask_file")
    with pytest.raises(ValueError, match="Некорректный"):
        validate_manifest(good, "unmask_file")


def test_sync_and_job_manifest_parity() -> None:
    """Same source + config => same logical manifest fields (§7.3)."""
    source = _build_package()
    _masked, entities, _keys, coverage = mask_docx_in_memory(source)
    ctx = {
        "masking_ruleset_version": 1,
        "exception_config_digest": "digest",
        "namespace_version": 1,
    }
    sync = build_mask_manifest(
        source_bytes=source,
        document_name="doc (замаскированный).docx",
        keys_name="doc (ключи демаскировки).yaml",
        entities=[e.model_dump() for e in entities],
        coverage=coverage.as_manifest(),
        cache_hit=False,
        **ctx,
    )
    job = build_mask_manifest(
        source_bytes=source,
        document_name="doc (замаскированный).docx",
        keys_name="doc (ключи демаскировки).yaml",
        entities=[e.model_dump() for e in entities],
        coverage=coverage.as_manifest(),
        cache_hit=False,
        **ctx,
    )
    assert json.dumps(sync, sort_keys=True, ensure_ascii=False) == json.dumps(job, sort_keys=True, ensure_ascii=False)
    assert sync["input"]["size_bytes"] == len(source)
    assert sync["statistics"]["total_occurrences"] == len(entities)
