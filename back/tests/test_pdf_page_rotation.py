import hashlib
import json
import zipfile
from pathlib import Path
from typing import cast

import pytest
from PIL import Image, ImageDraw
from pypdf import PdfReader
from pypdf.generic import DictionaryObject, EncodedStreamObject

from src.pdf_ocr import service
from src.pdf_ocr.geometry import Word
from src.pdf_ocr.limits import PdfReviewError
from src.pdf_ocr.recovery import create, restore


@pytest.fixture
def rotation_source(tmp_path: Path):
    original = tmp_path / "source.png"
    with Image.new("RGB", (160, 240), "white") as image:
        ImageDraw.Draw(image).rectangle((9, 15, 44, 35), fill="black")
        image.save(original)
    digest = hashlib.sha256(original.read_bytes()).hexdigest()
    pages = [
        {
            "page": number,
            "width": 160,
            "height": 240,
            "raster_sha256": digest,
            "ocr_status": "ready",
            "transform": {"orientation_degrees": 0, "deskew_degrees": 0},
            "candidates": [],
        }
        for number in (1, 2)
    ]
    review = {"analysis_id": "a" * 64, "source_sha256": "b" * 64, "pages": pages, "selected_types": ["amount"]}
    source = tmp_path / "review.zip"
    with zipfile.ZipFile(source, "w") as archive:
        archive.writestr("review.json", json.dumps(review))
        archive.write(original, "page-0001.png")
        archive.write(original, "page-0002.png")
    output = tmp_path / "output"
    output.mkdir()
    return source, output, original, review


@pytest.mark.parametrize(
    ("angle", "transpose"),
    [(90, Image.Transpose.ROTATE_270), (-90, Image.Transpose.ROTATE_90), (180, Image.Transpose.ROTATE_180)],
)
def test_rotation_preserves_other_pages_and_restores_canonical_pixels(rotation_source, monkeypatch, angle, transpose):
    source, output, original, review = rotation_source
    reads = []

    def recognize(image: Image.Image, path: Path) -> list[Word]:
        reads.append((image.size, path.name))
        return [Word("1250", 8, 8, 28, 16, 95)]

    monkeypatch.setattr(service, "recognize", recognize)
    monkeypatch.setattr(
        service,
        "find_entities",
        lambda *_: [{"box": [8, 8, 36, 24], "regions": [[8, 8, 36, 24]], "label": "amount"}],
    )
    service.rotate_review_page(
        source,
        output,
        {"rotation": {"analysis_id": review["analysis_id"], "page": 2, "angle": angle}, "runtime_digest": "test"},
        lambda _: None,
    )
    rotated = json.loads((output / "review.json").read_bytes())
    target = rotated["pages"][1]
    with Image.open(original) as image, image.transpose(transpose) as expected:
        assert reads == [(expected.size, "page-0002.png")]
        assert (target["width"], target["height"]) == expected.size
        expected_pixels = expected.tobytes()
    with Image.open(output / "page-0002.png") as new_image:
        assert new_image.tobytes() == expected_pixels
    assert (output / "page-0001.png").read_bytes() == original.read_bytes()
    assert rotated["pages"][0] == review["pages"][0]
    assert target["raster_sha256"] != review["pages"][1]["raster_sha256"]
    assert target["words"][0]["id"] == "p2-l0-w0"
    assert rotated["analysis_id"] != review["analysis_id"]
    assert rotated["source_sha256"] == review["source_sha256"]
    request = {
        "analysis_id": rotated["analysis_id"],
        "source_sha256": rotated["source_sha256"],
        "selected_types": ["amount"],
        "decisions": [{**target["candidates"][0], "decision": "accepted"}],
    }
    with pytest.raises(PdfReviewError, match="pdf_stale_review"):
        service.validate_decisions(rotated, {**request, "analysis_id": review["analysis_id"]})
    with pytest.raises(PdfReviewError, match="pdf_page_unreviewed"):
        service.validate_decisions(rotated, request)
    request["manual_reviewed"] = [1, 2]
    masked, keys, restored = output / "masked.pdf", output / "keys.yaml", output / "restored.pdf"
    create(output, request, masked, keys)
    restore(masked, keys, restored)
    resources = cast("DictionaryObject", PdfReader(restored).pages[1]["/Resources"])
    rasters = cast("DictionaryObject", resources["/XObject"])
    raster = cast("EncodedStreamObject", rasters["/Raster"].get_object())
    assert raster.get_data() == expected_pixels


@pytest.mark.parametrize(("page", "angle", "error"), [(1, 45, "pdf_invalid_rotation"), (3, 90, "pdf_stale_review")])
def test_invalid_rotation_cannot_publish_new_metadata(rotation_source, page, angle, error):
    source, output, _, review = rotation_source
    with pytest.raises(PdfReviewError, match=error):
        service.rotate_review_page(
            source,
            output,
            {"rotation": {"page": page, "angle": angle, "analysis_id": review["analysis_id"]}},
            lambda _: None,
        )
    result = output / "review.json"
    assert not result.exists() or json.loads(result.read_bytes()) == review


def test_return_to_original_angle_still_requires_manually_reviewing_its_page(rotation_source, monkeypatch):
    source, output, original, review = rotation_source
    monkeypatch.setattr(service, "recognize", lambda *_: [Word("1250", 8, 8, 28, 16, 95)])
    for angle in (90, -90):
        destination = output / str(angle)
        destination.mkdir()
        service.rotate_review_page(
            source,
            destination,
            {"rotation": {"page": 2, "angle": angle, "analysis_id": review["analysis_id"]}, "runtime_digest": "test"},
            lambda _: None,
        )
        review = json.loads((destination / "review.json").read_bytes())
        source = output / f"{angle}.zip"
        with zipfile.ZipFile(source, "w") as archive:
            for entry in destination.iterdir():
                archive.write(entry, entry.name)
    target = review["pages"][1]
    assert target["transform"]["manual_rotation_degrees"] == 0
    assert target["manual_review_required"] is True
    with Image.open(destination / "page-0002.png") as rotated, Image.open(original) as initial:
        assert rotated.tobytes() == initial.tobytes()


def test_rotation_ocr_failure_leaves_the_original_review_intact(rotation_source, monkeypatch):
    source, output, _, review = rotation_source
    original = source.read_bytes()
    monkeypatch.setattr(service, "recognize", lambda *_: [])
    with pytest.raises(PdfReviewError, match="pdf_rotation_ocr_failed"):
        service.rotate_review_page(
            source,
            output,
            {"rotation": {"page": 2, "angle": 180, "analysis_id": review["analysis_id"]}, "runtime_digest": "test"},
            lambda _: None,
        )
    assert source.read_bytes() == original
    assert json.loads((output / "review.json").read_bytes()) == review
