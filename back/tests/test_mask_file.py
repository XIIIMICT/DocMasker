"""Tests for the /api/mask-file endpoint (multipart upload -> ZIP of masked .docx + keys)."""

import io
import json
import zipfile
from urllib.parse import unquote

from defusedxml.ElementTree import fromstring as safe_fromstring
from docx import Document as DocxDocument
from httpx2 import ASGITransport, AsyncClient
from test_docx import _build_docx

from src.config import get_settings
from src.jobs.operations import execute
from src.jobs.storage import ArtifactStore
from src.main import app
from src.masking.mapping import parse_keys_yaml


def _client() -> AsyncClient:
    transport = ASGITransport(app=app)
    return AsyncClient(transport=transport, base_url="http://test")


async def test_mask_file_returns_zip_of_docx_and_keys() -> None:
    async with _client() as client:
        response = await client.post(
            "/api/mask-file",
            files={
                "file": (
                    "доклад.docx",
                    _build_docx(),
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
        )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/zip")
    assert response.headers["cache-control"] == "no-store"
    disposition = response.headers["content-disposition"]
    assert "filename*=UTF-8''" in disposition
    assert unquote(disposition.split("filename*=UTF-8''")[1]) == "доклад (замаскированный).zip"

    # The versioned manifest is the single source of statistics/coverage (§7).
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        names = set(archive.namelist())
        assert names == {
            "доклад (замаскированный).docx",
            "доклад (ключи демаскировки).yaml",
            "manifest.json",
        }
        masked_docx = archive.read("доклад (замаскированный).docx")
        keys_yaml = archive.read("доклад (ключи демаскировки).yaml").decode("utf-8")
        manifest = json.loads(archive.read("manifest.json").decode("utf-8"))

    assert manifest["schema_version"] == 1
    assert manifest["operation"] == "mask_file"
    assert manifest["status"] == "succeeded"
    assert manifest["statistics"]["total_occurrences"] >= 4
    assert manifest["statistics"]["occurrences_by_label"]["person"] == 3
    assert manifest["statistics"]["occurrences_by_label"]["phone"] == 2
    assert "main_document" in manifest["coverage"]["processed_parts"]

    document = DocxDocument(io.BytesIO(masked_docx))
    text = "\n".join(p.text for p in document.paragraphs)
    assert "Иван Петров" not in text
    assert "[PERSON_1]" in text

    keys = parse_keys_yaml(keys_yaml)
    assert keys["Физлица"] == ["Иван Петров", "Иван Петрова"]
    assert keys["Номера телефонов"] == ["+7 900 123-45-67"]


async def test_docx_review_proposals_and_accepted_export() -> None:
    source = _build_docx()
    async with _client() as client:
        review = await client.post(
            "/api/review-file",
            files={
                "file": (
                    "доклад.docx",
                    source,
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
        )

        assert review.status_code == 200
        proposals = review.json()
        assert proposals
        assert all(item["part"] and item["container_index"] >= 0 and item["node_ranges"] for item in proposals)
        first = proposals[0]
        decisions = [
            {
                "id": item["id"],
                "part": item["part"],
                "container_index": item["container_index"],
                "label": item["label"],
                "text": item["text"],
                "start": item["start"],
                "end": item["end"],
                "accepted": item["id"] == first["id"],
            }
            for item in proposals
        ]
        exported = await client.post(
            "/api/apply-review",
            files={
                "file": (
                    "доклад.docx",
                    source,
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                ),
                "decisions": (None, json.dumps(decisions, ensure_ascii=False)),
            },
        )

    assert exported.status_code == 200
    with zipfile.ZipFile(io.BytesIO(exported.content)) as archive:
        masked = archive.read("доклад (замаскированный).docx")
        keys_yaml = archive.read("доклад (ключи демаскировки).yaml").decode("utf-8")
    with zipfile.ZipFile(io.BytesIO(masked)) as archive:
        xml_text = " ".join(
            value
            for name in archive.namelist()
            if name.endswith((".xml", ".rels"))
            for value in (element.text or "" for element in safe_fromstring(archive.read(name)).iter())
        )
    masked_text = "\n".join(paragraph.text for paragraph in DocxDocument(io.BytesIO(masked)).paragraphs)
    assert f"[{first['label'].upper()}_1]" in masked_text
    assert first["text"] in keys_yaml
    for decision in decisions:
        if not decision["accepted"]:
            assert " ".join(xml_text.split()).find(decision["text"]) >= 0


def test_review_and_apply_review_job_operations(tmp_path) -> None:
    job_id = "12345678-1234-4234-8234-123456789abc"
    store = ArtifactStore(tmp_path)
    store.write(job_id, "input", _build_docx())
    store.write(job_id, "kind", b"review_docx")
    store.write(job_id, "keys", b"False")
    store.write(job_id, "name", "доклад.docx".encode())

    proposals_archive = execute(store, job_id, progress=lambda *_: None)
    proposals = json.loads(proposals_archive["review.json"])
    assert proposals
    assert all(proposal["part"] and proposal["node_ranges"] for proposal in proposals)

    decisions = [{**proposal, "accepted": True} for proposal in proposals]
    store.write(job_id, "kind", b"apply_review")
    store.write(job_id, "keys", json.dumps(decisions, ensure_ascii=False).encode())
    export = execute(store, job_id, progress=lambda *_: None)
    output_name = next(name for name in export if name.endswith(".docx"))
    output_text = "\n".join(paragraph.text for paragraph in DocxDocument(io.BytesIO(export[output_name])).paragraphs)
    assert "Иван Петров" not in output_text


async def test_docx_review_selection_returns_a_verified_locator_for_manual_text() -> None:
    document = DocxDocument(io.BytesIO(_build_docx()))
    document.add_paragraph("Секретный проект Орбита")
    buffer = io.BytesIO()
    document.save(buffer)
    source = buffer.getvalue()
    container_text = "Секретный проект Орбита"
    text = "Орбита"
    start = container_text.index(text)
    async with _client() as client:
        response = await client.post(
            "/api/review-selection",
            files={
                "file": ("ручная-проверка.docx", source),
                "container_text": (None, container_text),
                "text": (None, text),
                "start": (None, str(start)),
                "end": (None, str(start + len(text))),
                "label": (None, "organization"),
            },
        )

    assert response.status_code == 200
    proposal = response.json()
    assert proposal["part"] == "word/document.xml"
    assert proposal["paragraph_index"] is not None
    assert proposal["container_text"] == container_text
    assert proposal["text"] == text
    assert proposal["node_ranges"]


async def test_docx_review_search_finds_and_applies_all_case_variants() -> None:
    document = DocxDocument()
    document.add_paragraph("Каштанов подписал договор.")
    document.add_paragraph("каШТаНов согласовал приложение.")
    document.sections[0].header.paragraphs[0].add_run("КАШТАНОВ")
    buffer = io.BytesIO()
    document.save(buffer)
    source = buffer.getvalue()

    async with _client() as client:
        response = await client.post(
            "/api/review-search",
            files={"file": ("search.docx", source), "text": (None, "каштанов"), "label": (None, "person")},
        )
        assert response.status_code == 200
        proposals = response.json()
        assert [item["text"] for item in proposals] == ["Каштанов", "каШТаНов", "КАШТАНОВ"]
        assert {item["part"] for item in proposals} == {"word/document.xml", "word/header1.xml"}

        decisions = [
            {
                "id": item["id"],
                "part": item["part"],
                "container_index": item["container_index"],
                "label": item["label"],
                "text": item["text"],
                "start": item["start"],
                "end": item["end"],
                "accepted": True,
            }
            for item in proposals
        ]
        export = await client.post(
            "/api/apply-review",
            files={"file": ("search.docx", source), "decisions": (None, json.dumps(decisions, ensure_ascii=False))},
        )

    assert export.status_code == 200
    with zipfile.ZipFile(io.BytesIO(export.content)) as archive:
        masked = archive.read("search (замаскированный).docx")
    masked_document = DocxDocument(io.BytesIO(masked))
    assert all("каштанов" not in paragraph.text.casefold() for paragraph in masked_document.paragraphs)
    assert "[PERSON_1]" in " ".join(paragraph.text for paragraph in masked_document.paragraphs)


async def test_docx_review_rejects_modified_source_span() -> None:
    source = _build_docx()
    async with _client() as client:
        review = await client.post("/api/review-file", files={"file": ("source.docx", source)})
        item = review.json()[0]
        item["text"] = "подменённый фрагмент"
        item["accepted"] = True
        exported = await client.post(
            "/api/apply-review",
            files={"file": ("source.docx", source), "decisions": (None, json.dumps([item], ensure_ascii=False))},
        )
    assert exported.status_code == 422


async def test_mask_file_counts_occurrences_across_paragraphs() -> None:
    # Regression: identical local spans in different paragraphs used to collapse
    # into one reported entity, undercounting X-Masked-Count / X-Masked-Breakdown.
    doc = DocxDocument()
    for index in range(4):
        doc.add_paragraph(f"Сотрудник {index}: Смирнова Анна Павловна")
    buffer = io.BytesIO()
    doc.save(buffer)

    async with _client() as client:
        response = await client.post(
            "/api/mask-file",
            files={
                "file": (
                    "список.docx",
                    buffer.getvalue(),
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
        )

    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        manifest = json.loads(archive.read("manifest.json").decode("utf-8"))
    assert manifest["statistics"]["total_occurrences"] == 4
    assert manifest["statistics"]["occurrences_by_label"] == {"person": 4}


async def test_mask_file_rejects_non_docx() -> None:
    async with _client() as client:
        response = await client.post("/api/mask-file", files={"file": ("notes.txt", b"hello", "text/plain")})

    assert response.status_code == 422
    assert response.json()["detail"] == "Файл должен иметь расширение .docx."


async def test_mask_file_rejects_empty_file() -> None:
    async with _client() as client:
        response = await client.post(
            "/api/mask-file",
            files={"file": ("empty.docx", b"", "application/octet-stream")},
        )

    assert response.status_code == 422
    assert response.json()["detail"] == "Файл пуст."


async def test_mask_file_rejects_garbage_bytes_with_415() -> None:
    # Regression: garbage bytes used to escape the endpoint as a 500.
    async with _client() as client:
        response = await client.post(
            "/api/mask-file",
            files={
                "file": (
                    "мусор.docx",
                    b"definitely not a zip archive" * 100,
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
        )

    assert response.status_code == 415
    assert response.json()["detail"] == "Файл не является корректным DOCX (повреждённый архив)."


async def test_mask_file_rejects_non_docx_zip_with_415() -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("readme.txt", "valid zip, not a document")

    async with _client() as client:
        response = await client.post(
            "/api/mask-file",
            files={
                "file": (
                    "не-документ.docx",
                    buffer.getvalue(),
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
        )

    assert response.status_code == 415
    assert response.json()["detail"] == "Файл не является корректным DOCX (отсутствуют части пакета Word)."


async def test_mask_file_rejects_oversized_upload_with_413() -> None:
    # The endpoint must enforce its own limit (the front is not a trust boundary).
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr("word/document.xml", "<document/>")
        archive.writestr("word/blob.xml", b"0" * (2 * 1024 * 1024))

    with OverrideSettings(max_upload_mb=1):
        async with _client() as client:
            response = await client.post(
                "/api/mask-file",
                files={
                    "file": (
                        "большой.docx",
                        buffer.getvalue(),
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    )
                },
            )

    assert response.status_code == 413


class OverrideSettings:
    """Temporarily override attributes of the cached Settings (request-scoped limits)."""

    def __init__(self, **overrides: object) -> None:
        self.overrides = overrides
        self.original: dict[str, object] = {}

    def __enter__(self) -> None:
        settings = get_settings()
        self.original = {name: getattr(settings, name) for name in self.overrides}
        for name, value in self.overrides.items():
            setattr(settings, name, value)

    def __exit__(self, *exception: object) -> None:
        settings = get_settings()
        for name, value in self.original.items():
            setattr(settings, name, value)


async def test_unmask_file_returns_zip_of_docx_and_manifest() -> None:
    """The restored document and unused-keys manifest ride in one ZIP (no PII headers)."""
    masked_archive = await _mask_archive()
    with zipfile.ZipFile(io.BytesIO(masked_archive)) as archive:
        masked_docx = archive.read("отчёт (замаскированный).docx")
        keys_yaml = archive.read("отчёт (ключи демаскировки).yaml").decode("utf-8")

    async with _client() as client:
        response = await client.post(
            "/api/unmask-file",
            files={
                "file": (
                    "отчёт.docx",
                    masked_docx,
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
            data={"keys": keys_yaml},
        )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/zip")
    assert "x-unused-keys" not in response.headers
    disposition = response.headers["content-disposition"]
    assert unquote(disposition.split("filename*=UTF-8''")[1]) == "отчёт (демаскированный).zip"

    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        names = set(archive.namelist())
        assert names == {"отчёт (демаскированный).docx", "manifest.json"}
        restored_docx = archive.read("отчёт (демаскированный).docx")
        manifest = json.loads(archive.read("manifest.json").decode("utf-8"))

    assert manifest["operation"] == "unmask_file"
    assert manifest["status"] == "succeeded"
    assert manifest["statistics"]["unused_keys"] == []
    document = DocxDocument(io.BytesIO(restored_docx))
    text = "\n".join(p.text for p in document.paragraphs)
    assert "Иван Петров" in text
    assert "[PERSON_1]" not in text


async def test_unmask_file_reports_unused_keys_in_manifest() -> None:
    # Legacy files without a bound metadata record still support unused-key reports.
    legacy = DocxDocument(io.BytesIO(_build_docx()))
    legacy.core_properties.author = ""
    legacy.core_properties.last_modified_by = ""
    buffer = io.BytesIO()
    legacy.save(buffer)
    masked_archive = await _mask_archive(buffer.getvalue())
    with zipfile.ZipFile(io.BytesIO(masked_archive)) as archive:
        masked_docx = archive.read("отчёт (замаскированный).docx")
        keys_yaml = archive.read("отчёт (ключи демаскировки).yaml").decode("utf-8")
    keys_with_extra = keys_yaml + '\nСсылки:\n  - "https://never-mentioned.example"'

    async with _client() as client:
        response = await client.post(
            "/api/unmask-file",
            files={
                "file": (
                    "отчёт.docx",
                    masked_docx,
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
            data={"keys": keys_with_extra},
        )

    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        manifest = json.loads(archive.read("manifest.json").decode("utf-8"))
    # yaml12 strips the quotes on parse, so the value arrives unquoted.
    assert manifest["statistics"]["unused_keys"] == ["https://never-mentioned.example"]


async def test_unmask_file_rejects_garbage_bytes_with_415() -> None:
    async with _client() as client:
        response = await client.post(
            "/api/unmask-file",
            files={
                "file": (
                    "мусор.docx",
                    b"not a zip at all" * 50,
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
            data={"keys": "Физлица:\n  - Иванов Иван Иванович"},
        )

    assert response.status_code == 415


async def _mask_archive(source: bytes | None = None) -> bytes:
    async with _client() as client:
        response = await client.post(
            "/api/mask-file",
            files={
                "file": (
                    "отчёт.docx",
                    source or _build_docx(),
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
        )
    assert response.status_code == 200
    return response.content


async def test_mask_file_processes_comments_part_instead_of_warning() -> None:
    # §6.5: supported parts are processed, no best-effort warning header.
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as outer:
        inner = io.BytesIO(_build_docx())
        with zipfile.ZipFile(inner) as source:
            for info in source.infolist():
                outer.writestr(info, source.read(info.filename))
        outer.writestr(
            "word/comments.xml",
            '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            "<w:comment><w:p><w:r><w:t>Иван Петров</w:t></w:r></w:p></w:comment></w:comments>",
        )

    async with _client() as client:
        response = await client.post(
            "/api/mask-file",
            files={
                "file": (
                    "doc.docx",
                    buffer.getvalue(),
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
        )
    assert response.status_code == 200
    assert "x-docx-unsupported-parts" not in response.headers
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        manifest = json.loads(archive.read("manifest.json").decode("utf-8"))
    assert "main_document" in manifest["coverage"]["processed_parts"]


async def test_mask_file_plain_docx_is_complete() -> None:
    async with _client() as client:
        response = await client.post(
            "/api/mask-file",
            files={
                "file": (
                    "doc.docx",
                    _build_docx(),
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                )
            },
        )
    assert response.status_code == 200
    assert "x-docx-unsupported-parts" not in response.headers
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        manifest = json.loads(archive.read("manifest.json").decode("utf-8"))
    assert manifest["complete"] is True
    assert manifest["coverage"]["rejected_parts"] == []
