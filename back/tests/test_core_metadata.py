"""Synthetic acceptance for reversible, field-bound Office author metadata."""

from io import BytesIO
from zipfile import ZipFile

import pytest
from docx import Document
from openpyxl import Workbook

from src.masking.docx_service import apply_docx_review_in_memory, unmask_docx_in_memory
from src.masking.mapping import placeholders_from_document, validate_keys_yaml
from src.masking.rule_based import RuleBasedMasker
from src.masking.xlsx_service import apply_xlsx_review_in_memory, unmask_xlsx_in_memory

etree = __import__("lxml.etree", fromlist=["etree"])

AUTHOR = " Синтетический автор Альфа & Ω "
EDITOR = "Синтетический редактор Бета 📎"
DC = "http://purl.org/dc/elements/1.1/"
CP = "http://schemas.openxmlformats.org/package/2006/metadata/core-properties"


def make_source(kind: str, *, author: str = AUTHOR, editor: str = EDITOR) -> bytes:
    output = BytesIO()
    if kind == "docx":
        doc = Document()
        doc.add_paragraph("Открытый синтетический текст.")
        doc.core_properties.author = author
        doc.core_properties.last_modified_by = editor
        doc.core_properties.title = "Синтетический заголовок"
        doc.save(output)
    else:
        book = Workbook()
        book.active["A1"] = "Открытый синтетический текст."
        book.active["B1"] = 1250
        book.active["C1"] = "=B1*2"
        book.properties.creator = author
        book.properties.lastModifiedBy = editor
        book.properties.title = "Синтетический заголовок"
        book.save(output)
    return output.getvalue()


def properties(data: bytes) -> dict[str, str | None]:
    with ZipFile(BytesIO(data)) as archive:
        root = etree.fromstring(archive.read("docProps/core.xml"))
    return {
        "author": root.findtext(f"{{{DC}}}creator"),
        "editor": root.findtext(f"{{{CP}}}lastModifiedBy"),
        "title": root.findtext(f"{{{DC}}}title"),
    }


def mask(kind: str, source: bytes):
    if kind == "docx":
        result, _, keys, _ = apply_docx_review_in_memory(source, [])
    else:
        result, keys, _ = apply_xlsx_review_in_memory(source, [], RuleBasedMasker())
    return result, keys.to_yaml()


def restore(kind: str, source: bytes, keys: str) -> bytes:
    placeholders = placeholders_from_document(validate_keys_yaml(keys))
    if kind == "docx":
        return unmask_docx_in_memory(source, placeholders, keys_yaml=keys)[0]
    return unmask_xlsx_in_memory(source, placeholders, keys_yaml=keys)


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
def test_authors_are_masked_and_restored_to_their_own_fields(kind):
    source = make_source(kind)
    original = source[:]
    result, keys = mask(kind, source)
    masked = properties(result)
    assert masked["author"] == "[DOC_AUTHOR]"
    assert masked["editor"] == "[DOC_LAST_MODIFIED_BY]"
    restored = properties(restore(kind, result, keys))
    assert restored["author"] == AUTHOR
    assert restored["editor"] == EDITOR
    assert restored["title"] == ("" if kind == "docx" else "Синтетический заголовок")
    assert source == original
    _, foreign = mask(kind, make_source(kind, author="Иной синтетический автор", editor="Иной редактор"))
    with pytest.raises(ValueError, match=r"свойства|Свойства|Ключи"):
        restore(kind, result, foreign)
    with pytest.raises(ValueError, match=r"свойства|Свойства|Ключи"):
        restore(kind, result, "Физлица:\n  - Чужой синтетический ключ\n")


def replace_core(source: bytes, core: bytes) -> bytes:
    output = BytesIO()
    with ZipFile(BytesIO(source)) as archive, ZipFile(output, "w") as target:
        for info in archive.infolist():
            target.writestr(info, core if info.filename == "docProps/core.xml" else archive.read(info))
    return output.getvalue()


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
@pytest.mark.parametrize("state", ["missing", "empty", "one", "whitespace"])
def test_empty_missing_and_independent_fields(kind, state):
    source = make_source(kind)
    with ZipFile(BytesIO(source)) as archive:
        root = etree.fromstring(archive.read("docProps/core.xml"))
    for tag in [f"{{{DC}}}creator", f"{{{CP}}}lastModifiedBy"]:
        element = root.find(tag)
        if state == "missing" or (state == "one" and tag.endswith("lastModifiedBy")):
            root.remove(element)
        elif state in {"empty", "whitespace"}:
            element.text = "" if state == "empty" else " \r\n\t "
    source = replace_core(source, etree.tostring(root, encoding="UTF-8"))
    before = properties(source)
    result, keys = mask(kind, source)
    masked = properties(result)
    for field in ["author", "editor"]:
        if before[field]:
            assert masked[field] in {"[DOC_AUTHOR]", "[DOC_LAST_MODIFIED_BY]"}
        else:
            assert not masked[field]
    if keys:
        restored = properties(restore(kind, result, keys))
        for field in ["author", "editor"]:
            assert (restored[field] or "") == (before[field] or "")
            if before[field] is None:
                assert restored[field] is None


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
def test_metadata_changes_only_the_two_raw_field_fragments(kind):
    from src.masking.core_metadata import mask_core_metadata, unwrap_core_metadata
    from src.masking.mapping import MaskKeys

    source = make_source(kind)
    with ZipFile(BytesIO(source)) as archive:
        root = etree.fromstring(archive.read("docProps/core.xml"))
    # Alternate prefixes/UTF-16 and escaped control characters must remain safe.
    source = replace_core(source, etree.tostring(root, encoding="UTF-16", xml_declaration=True))
    result, keys = mask_core_metadata(source, source, MaskKeys(), kind)
    with ZipFile(BytesIO(source)) as original, ZipFile(BytesIO(result)) as masked:
        assert original.namelist() == masked.namelist()
        for name in original.namelist():
            if name != "docProps/core.xml":
                assert original.read(name) == masked.read(name)
    unwrapped, _, _ = unwrap_core_metadata(result, keys.to_yaml(), kind)
    with ZipFile(BytesIO(source)) as original, ZipFile(BytesIO(unwrapped)) as restored:
        assert {n: original.read(n) for n in original.namelist()} == {n: restored.read(n) for n in restored.namelist()}


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
def test_tampered_metadata_record_is_rejected(kind):
    import base64
    import json

    from src.masking.core_metadata import PREFIX, CoreMetadataError

    result, keys = mask(kind, make_source(kind))
    line = next(line for line in keys.splitlines() if line.startswith(PREFIX))
    record = json.loads(base64.b64decode(line[len(PREFIX) :]))
    assert record["fields"]["dc:creator"] == AUTHOR
    assert record["fields"]["cp:lastModifiedBy"] == EDITOR
    record["fields"]["dc:creator"] = "Подменённый синтетический автор"
    bad = keys.replace(line, PREFIX + base64.b64encode(json.dumps(record).encode()).decode())
    with pytest.raises(CoreMetadataError):
        restore(kind, result, bad)


def test_foreign_metadata_keys_fail_durable_restore_without_retry_or_artifact(tmp_path):
    from uuid import uuid4

    from src.jobs.operations import JobExecutionError, execute
    from src.jobs.storage import ArtifactStore

    result, _ = mask("docx", make_source("docx"))
    _, foreign = mask("docx", make_source("docx", author="Другой синтетический автор"))
    store = ArtifactStore(tmp_path)
    job_id = str(uuid4())
    for suffix, value in {
        "kind": b"unmask_file",
        "input": result,
        "keys": foreign.encode(),
        "name": b"synthetic.docx",
    }.items():
        store.write(job_id, suffix, value)
    with pytest.raises(JobExecutionError) as caught:
        execute(store, job_id, progress=lambda *_: None)
    assert caught.value.code == "invalid_keys"
    assert not caught.value.retryable
    assert not store.exists(job_id, "result")


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
def test_xml_closing_tag_whitespace_and_existing_neutral_values(kind):
    from src.masking.core_metadata import mask_core_metadata, unwrap_core_metadata
    from src.masking.mapping import MaskKeys

    source = make_source(kind, author="[DOC_AUTHOR]", editor="[DOC_LAST_MODIFIED_BY]")
    with ZipFile(BytesIO(source)) as archive:
        core = archive.read("docProps/core.xml").replace(b"</dc:creator>", b"</dc:creator  >")
    source = replace_core(source, core)
    result, keys = mask_core_metadata(source, source, MaskKeys(), kind)
    assert "# core-properties-recovery-v1 " in keys.to_yaml()
    unwrapped, _, _ = unwrap_core_metadata(result, keys.to_yaml(), kind)
    assert unwrapped == source


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
def test_duplicate_core_author_is_rejected(kind):
    from src.masking.core_metadata import CoreMetadataError, mask_core_metadata
    from src.masking.mapping import MaskKeys

    source = make_source(kind)
    with ZipFile(BytesIO(source)) as archive:
        root = etree.fromstring(archive.read("docProps/core.xml"))
    etree.SubElement(root, f"{{{DC}}}creator").text = "Дубликат"
    source = replace_core(source, etree.tostring(root))
    with pytest.raises(CoreMetadataError):
        mask_core_metadata(source, source, MaskKeys(), kind)


@pytest.mark.parametrize("kind", ["docx", "xlsx"])
@pytest.mark.parametrize("invalid", ["root", "oversized", "nested", "missing-export"])
def test_ambiguous_or_unavailable_metadata_cannot_silently_escape_protection(kind, invalid):
    from src.masking.core_metadata import LIMIT, CoreMetadataError, mask_core_metadata
    from src.masking.mapping import MaskKeys

    source = make_source(kind)
    if invalid == "missing-export":
        output = BytesIO()
        with ZipFile(BytesIO(source)) as archive, ZipFile(output, "w") as target:
            for info in archive.infolist():
                if info.filename != "docProps/core.xml":
                    target.writestr(info, archive.read(info))
        result = output.getvalue()
    else:
        with ZipFile(BytesIO(source)) as archive:
            root = etree.fromstring(archive.read("docProps/core.xml"))
        if invalid == "root":
            root.tag = "unexpected"
        elif invalid == "oversized":
            root.find(f"{{{DC}}}creator").text = "x" * (LIMIT + 1)
        else:
            etree.SubElement(root.find(f"{{{DC}}}creator"), "nested").text = "Неоднозначный текст"
        source = result = replace_core(source, etree.tostring(root))
    with pytest.raises(CoreMetadataError):
        mask_core_metadata(source, result, MaskKeys(), kind)
