"""Synthetic page bindings, pixel export, limits and failure gates."""

import hashlib
import json
from typing import Any, cast

import numpy as np
import pytest
from PIL import Image, ImageDraw
from pypdf import PdfReader
from pypdf.generic import DictionaryObject

from src.pdf_ocr.geometry import Word
from src.pdf_ocr.limits import PdfReviewError
from src.pdf_ocr.money import find_amounts
from src.pdf_ocr.service import export, validate_decisions


@pytest.fixture
def review_files(tmp_path):
    image = Image.new("RGB", (600, 800), "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle((30, 80, 190, 110), fill="blue")
    draw.rectangle((300, 80, 460, 110), fill="blue")
    image.save(tmp_path / "page-0001.png")
    digest = hashlib.sha256((tmp_path / "page-0001.png").read_bytes()).hexdigest()
    candidates = [
        {"id": f"p1-c{i + 1}", "page": 1, "raster_sha256": digest, "regions": [b]}
        for i, b in enumerate([[25, 75, 195, 115], [295, 75, 465, 115]])
    ]
    review = {
        "analysis_id": "analysis",
        "source_sha256": "source",
        "pages": [
            {
                "page": 1,
                "width": 600,
                "height": 800,
                "raster_sha256": digest,
                "ocr_status": "ready",
                "candidates": candidates,
            }
        ],
    }
    (tmp_path / "review.json").write_text(json.dumps(review))
    request = {
        "analysis_id": "analysis",
        "source_sha256": "source",
        "manual_reviewed": [],
        "decisions": [{**c, "decision": "accepted" if i == 0 else "rejected"} for i, c in enumerate(candidates)],
    }
    return tmp_path, review, request


def test_fresh_raster_only_pdf_and_independent_control(review_files):
    folder, review, request = review_files
    original = (folder / "page-0001.png").read_bytes()
    destination = folder / "masked.pdf"
    export(folder, request, destination)
    reader = PdfReader(destination)
    assert reader.metadata is None
    assert not reader.attachments
    assert not reader.pages[0].extract_text()
    assert set(cast("DictionaryObject", reader.trailer["/Root"])) <= {"/Type", "/Pages"}
    image = cast("Any", reader.pages[0]["/Resources"])["/XObject"]["/Raster"].get_object()
    pixels = np.frombuffer(image.get_data(), dtype=np.uint8).reshape((800, 600, 3))
    assert (pixels[75:115, 25:195] == 0).all()
    assert (pixels[80:111, 300:461] == [0, 0, 255]).all()
    assert (folder / "page-0001.png").read_bytes() == original
    assert len(validate_decisions(review, request)[1]) == 1


def test_explicit_full_address_mask_absorbs_contained_finding_and_keeps_control(review_files):
    folder, review, request = review_files
    partial = request["decisions"][0]
    full = {**partial, "id": "manual-full-address", "regions": [[15, 60, 210, 135]], "review_kind": "manual"}
    partial["merged_into"] = full["id"]
    request["decisions"].append(full)
    assert validate_decisions(review, request) == {1: full["regions"]}
    output = folder / "covered.pdf"
    export(folder, request, output)
    reader = PdfReader(output)
    image = cast("Any", reader.pages[0]["/Resources"])["/XObject"]["/Raster"].get_object()
    pixels = np.frombuffer(image.get_data(), dtype=np.uint8).reshape((800, 600, 3))
    assert (pixels[60:135, 15:210] == 0).all()
    assert (pixels[80:111, 300:461] == [0, 0, 255]).all()
    assert not reader.pages[0].extract_text()


@pytest.mark.parametrize(
    "mutation",
    [
        lambda ds: ds[0].update(merged_into="missing"),
        lambda ds: ds[-1].update(decision="rejected"),
        lambda ds: ds[-1].pop("review_kind"),
        lambda ds: ds[-1].update(regions=[[15, 60, 190, 135]]),
        lambda ds: ds[0].update(decision="rejected"),
        lambda ds: ds[-1].update(merged_into=ds[0]["id"]),
    ],
)
def test_forged_or_incomplete_address_merge_is_atomic(review_files, mutation):
    folder, _, request = review_files
    partial = request["decisions"][0]
    full = {**partial, "id": "manual-full-address", "regions": [[15, 60, 210, 135]], "review_kind": "manual"}
    partial["merged_into"] = full["id"]
    request["decisions"].append(full)
    mutation(request["decisions"])
    with pytest.raises(PdfReviewError):
        export(folder, request, folder / "invalid.pdf")
    assert not (folder / "invalid.pdf").exists()


@pytest.mark.parametrize(
    ("mutation", "code"),
    [
        (lambda x: x.update(source_sha256="other"), "pdf_stale_review"),
        (lambda x: x.update(analysis_id="other"), "pdf_stale_review"),
        (lambda x: x["decisions"].pop(), "pdf_invalid_decisions"),
        (lambda x: x["decisions"].append(x["decisions"][0]), "pdf_invalid_decisions"),
        (lambda x: x["decisions"][0].update(decision="pending"), "pdf_unresolved"),
        (lambda x: x["decisions"][0].update(page=2), "pdf_stale_review"),
        (lambda x: x["decisions"][0].update(regions=[[0, 0, 0, 50]], review_kind="manual"), "pdf_invalid_region"),
        (
            lambda x: x["decisions"][0].update(regions=[[0, 0, float("nan"), 50]], review_kind="manual"),
            "pdf_invalid_region",
        ),
        (lambda x: x["decisions"][0].update(regions=[[20, 20, 700, 200]], review_kind="manual"), "pdf_invalid_region"),
        (lambda x: x["decisions"][0].update(regions=[[20, 20, 50, 50]]), "pdf_invalid_region"),
        (lambda x: x["decisions"][0].update(regions=[[20, 20, 500, 200]], review_kind="manual"), "pdf_region_conflict"),
    ],
)
def test_atomic_validation_no_partial_pdf(review_files, mutation, code):
    folder, _, request = review_files
    mutation(request)
    with pytest.raises(PdfReviewError, match=code):
        export(folder, request, folder / "masked.pdf")
    assert not (folder / "masked.pdf").exists()


def test_failed_page_requires_manual_review_and_mask_reacceptance(review_files):
    _, review, request = review_files
    review["pages"][0]["ocr_status"] = "error"
    with pytest.raises(PdfReviewError, match="pdf_page_unreviewed"):
        validate_decisions(review, request)
    request["manual_reviewed"] = [1]
    manual = {
        "id": "manual-test",
        "page": 1,
        "raster_sha256": review["pages"][0]["raster_sha256"],
        "regions": [[10, 200, 200, 250]],
        "decision": "pending",
        "review_kind": "manual",
    }
    request["decisions"].append(manual)
    with pytest.raises(PdfReviewError, match="pdf_unresolved"):
        validate_decisions(review, request)
    manual["decision"] = "accepted"
    assert len(validate_decisions(review, request)[1]) == 2


def test_raster_hash_tampering_blocks_export(review_files):
    folder, _, request = review_files
    (folder / "page-0001.png").write_bytes(b"not original pixels")
    with pytest.raises(PdfReviewError, match="pdf_stale_review"):
        export(folder, request, folder / "masked.pdf")
    assert not (folder / "masked.pdf").exists()


def test_money_geometry_is_occurrence_bound_and_rates_are_not_money():
    image = Image.new("RGB", (1000, 500), "white")
    lines = ["Цена 1 250 руб. договор № 1250", "НДС 20% 250 руб.", "Цена 1 250 руб."]
    words = []
    for i, line in enumerate(lines):
        x = 20
        for token in line.split():
            words.append(Word(token, x, 20 + i * 70, len(token) * 12, 24, 95))
            x += len(token) * 12 + 10
    found = find_amounts(words, image)
    assert [c["value"] for c in found] == ["1250", "250", "1250"]
    assert found[0]["box"] != found[2]["box"]
    assert all(c["decision"] == "pending" for c in found)


def test_limits_before_allocation(monkeypatch, tmp_path):
    from src.pdf_ocr import service

    class Page:
        def get_size(self) -> tuple[float, float]:
            return 1e6, 1e6

        def render(self, **kwargs: object) -> None:
            pytest.fail("Raster allocated before pixel guard")

    class Document:
        def __len__(self) -> int:
            return 1

        def __getitem__(self, _) -> Page:
            return Page()

        def close(self) -> None:
            pass

    source = tmp_path / "source.pdf"
    source.write_bytes(b"%PDF-test")
    monkeypatch.setattr(service.pdfium, "PdfDocument", lambda _: Document())
    with pytest.raises(PdfReviewError, match="pdf_pixel_limit"):
        service.analyze(source, tmp_path, include_amounts=True, progress=lambda _: None)


def test_analysis_keeps_failed_raster_and_skips_detector_when_off(monkeypatch, tmp_path):
    from src.pdf_ocr import service

    class Bitmap:
        def to_pil(self) -> Image.Image:
            return Image.new("RGB", (100, 100), "white")

        def close(self) -> None:
            pass

    class Page:
        def get_size(self) -> tuple[float, float]:
            return 36, 36

        def render(self, **kwargs: object) -> Bitmap:
            return Bitmap()

        def close(self) -> None:
            pass

    class Document:
        def __len__(self) -> int:
            return 2

        def __getitem__(self, _) -> Page:
            return Page()

        def close(self) -> None:
            pass

    source = tmp_path / "input.pdf"
    source.write_bytes(b"%PDF-synthetic")
    monkeypatch.setattr(service.pdfium, "PdfDocument", lambda _: Document())
    monkeypatch.setattr(service, "prepare", lambda image: (image, [], {}))

    def fail(*args: object) -> None:
        msg = "synthetic failure"
        raise RuntimeError(msg)

    monkeypatch.setattr(service, "recognize", fail)
    service.analyze(source, tmp_path, include_amounts=True, progress=lambda _: None)
    review = json.loads((tmp_path / "review.json").read_bytes())
    assert [p["ocr_status"] for p in review["pages"]] == ["error", "error"]
    assert all((tmp_path / f"page-{i:04d}.png").exists() for i in [1, 2])
    service.analyze(source, tmp_path, include_amounts=False, progress=lambda _: None)
    other = json.loads((tmp_path / "review.json").read_bytes())
    assert other["analysis_id"] != review["analysis_id"]
    assert all(p["ocr_status"] == "not_requested" for p in other["pages"])
    monkeypatch.setattr(service, "recognize", lambda *_: [Word("корпус", 10, 10, 30, 10), Word("2", 45, 10, 10, 10)])
    monkeypatch.setattr(service, "find_entities", lambda *_: [])
    service.analyze(source, tmp_path, include_amounts=True, progress=lambda _: None)
    complete = json.loads((tmp_path / "review.json").read_bytes())
    assert complete["pages"][0]["candidates"] == []
    assert [word["text"] for word in complete["pages"][0]["words"]] == ["корпус", "2"]
    assert complete["pages"][0]["words"][1] == {"id": "p1-l0-w1", "line": 0, "text": "2", "box": [45, 10, 55, 20]}


def test_processing_lock_is_cross_process_and_nonblocking(tmp_path):
    import fcntl

    from src.pdf_ocr.isolated import run

    work = tmp_path / "work"
    work.mkdir()
    with (tmp_path / ".pdf-processing.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with pytest.raises(PdfReviewError, match="pdf_busy"):
            run("analyze", work)


def test_pdf_queue_serializes_across_lanes_without_blocking_legacy_jobs(pg_url, clean_jobs):
    from src.config import Settings
    from src.jobs.repository import JobRepository

    repository = JobRepository(Settings(DATABASE_URL=pg_url))
    try:
        first, created = repository.create_staging(
            "review_pdf", max_active=10, max_attempts=1, cache_key="synthetic-pdf-a"
        )
        assert created
        attached, created = repository.create_staging(
            "review_pdf", max_active=10, max_attempts=1, cache_key="synthetic-pdf-a"
        )
        assert not created
        assert attached.id == first.id
        second, created = repository.create_staging(
            "review_pdf", max_active=10, max_attempts=1, cache_key="synthetic-pdf-b", lane="enhanced"
        )
        assert created
        other, _ = repository.create_staging("review_docx", max_active=10, max_attempts=1, cache_key="synthetic-docx")
        for job in (first, second, other):
            repository.publish_staging(job.id, input_artifact="input", keys_artifact=None, ttl_seconds=300)

        claim = repository.claim_with_owner(lease_seconds=30, concurrency=2)
        assert claim is not None
        assert claim[0].id == first.id
        assert repository.claim_with_owner(lease_seconds=30, concurrency=2, lane="enhanced") is None
        unrelated = repository.claim_with_owner(lease_seconds=30, concurrency=2)
        assert unrelated is not None
        assert unrelated[0].id == other.id
        assert repository.request_cancel(first.id) == "cancelling"
        assert repository.claim_with_owner(lease_seconds=30, concurrency=2, lane="enhanced") is None
        repository.acknowledge_cancel(first.id, claim[1])
        next_pdf = repository.claim_with_owner(lease_seconds=30, concurrency=2, lane="enhanced")
        assert next_pdf is not None
        assert next_pdf[0].id == second.id
    finally:
        repository.dispose()
