import copy
import io
import json
from pathlib import Path
from typing import Any, cast
from unittest.mock import patch

import numpy as np
import pytest
from PIL import Image, ImageDraw
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from src.pdf_ocr import raster, service
from src.pdf_ocr import recovery as p

ROOT = Path(__file__).resolve().parents[1]


def build(folder):
    seed = folder / "seed"
    seed.mkdir()
    pages = []
    for n in range(1, 4):
        im = Image.new("RGB", (600, 800), "white")
        d = ImageDraw.Draw(im)
        d.text((40, 90), "1234567890", fill="black", font_size=25)
        d.text((340, 90), "1234567890", fill="black", font_size=25)
        d.rectangle((40, 300, 180, 400), fill=(40, 80, 120))
        d.line((10, 200, 590, 200), fill="black", width=2)
        noise = np.random.default_rng(n).integers(0, 256, (100, 140, 3), dtype=np.uint8)
        im.paste(Image.fromarray(noise), (40, 300))
        file = seed / service.page_name(n)
        im.save(file)
        pages.append(
            {
                "page": n,
                "width": 600,
                "height": 800,
                "raster_sha256": p.digest(file.read_bytes()),
                "ocr_status": "ready",
                "candidates": [],
            }
        )
    review = {"analysis_id": "seed", "source_sha256": "seed", "pages": pages}
    (seed / "review.json").write_text(json.dumps(review))
    service.export(seed, {**review, "manual_reviewed": [1, 2, 3], "decisions": []}, folder / "seed.pdf")
    writer = PdfWriter(clone_from=folder / "seed.pdf")
    writer.add_metadata({"/Title": "OLD_METADATA_SENTINEL"})
    writer.add_attachment("OLD_ATTACHMENT_SENTINEL.txt", b"OLD_ATTACHMENT_SENTINEL")
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    for page in writer.pages:
        cast("Any", page["/Resources"])[NameObject("/Font")] = DictionaryObject(
            {NameObject("/F1"): writer._add_object(font)}
        )
        stream = DecodedStreamObject()
        stream.set_data(
            cast("Any", page.get_contents()).get_data() + b" BT /F1 8 Tf 3 Tr 10 10 Td (OLD_OCR_SENTINEL) Tj ET"
        )
        page[NameObject("/Contents")] = writer._add_object(stream)
    writer.pages[1].rotate(90)
    writer.write(folder / "before.pdf")
    writer.close()
    canonical = folder / "canonical"
    canonical.mkdir()
    service.analyze(
        folder / "before.pdf",
        canonical,
        include_amounts=False,
        selected_types=(),
        progress=lambda _: None,
    )
    review = json.loads((canonical / "review.json").read_bytes())
    req = {k: review[k] for k in ("analysis_id", "source_sha256", "selected_types")}
    req.update(manual_reviewed=[1, 2, 3], decisions=[])

    def candidate(n, identifier, box) -> dict:
        return {
            "id": identifier,
            "page": n,
            "label": "amount",
            "raster_sha256": review["pages"][n - 1]["raster_sha256"],
            "regions": [box],
        }

    # Active types are added only to local review fixture; no detector/OCR services.
    review["selected_types"] = req["selected_types"] = ["amount"]
    a = candidate(1, "p1-a", [35.2, 80.4, 198.7, 126.2])
    b = candidate(1, "p1-b", [335, 80, 500, 127])
    c = candidate(1, "p1-c", [45, 305, 125, 350])
    e = candidate(1, "p1-e", [100, 330, 175, 395])
    review["pages"][0]["candidates"] = [a, b, c, e]
    req["decisions"] = [
        {**a, "decision": "accepted"},
        {**b, "decision": "rejected"},
        {**c, "decision": "accepted", "merged_into": "manual-merged"},
        {**e, "decision": "accepted", "merged_into": "manual-merged"},
        {
            **candidate(1, "manual-merged", [40, 300, 180, 400]),
            "decision": "accepted",
            "review_kind": "manual",
        },
        {
            **candidate(3, "manual-no-ocr", [40, 300, 180, 400]),
            "decision": "accepted",
            "review_kind": "manual",
        },
    ]
    (canonical / "review.json").write_text(json.dumps(review))
    p.create(canonical, req, folder / "masked.pdf", folder / "keys.yaml")
    p.restore(folder / "masked.pdf", folder / "keys.yaml", folder / "restored.pdf")
    return canonical, review, req


@pytest.fixture(scope="module")
def fixture(tmp_path_factory):
    folder = tmp_path_factory.mktemp("proof")
    return folder, build(folder)


def test_exact_pixels_and_structure(fixture):
    folder, (canonical, review, req) = fixture
    keys = p.parse_keys(p.bounded(folder / "keys.yaml"))
    masked = p.read_rasters(p.bounded(folder / "masked.pdf"), keys["pages"])
    restored = p.read_rasters(p.bounded(folder / "restored.pdf"), keys["pages"])
    masks = service.validate_decisions(review, req)
    for n, (out, back) in enumerate(zip(masked, restored, strict=True), 1):
        source = np.asarray(Image.open(canonical / service.page_name(n)))
        expected = source.copy()
        for box in masks.get(n, []):
            x1, y1, x2, y2 = service._clamp(box, out.width, out.height)
            expected[y1:y2, x1:x2] = 0
        assert np.array_equal(expected, np.asarray(out))
        assert np.array_equal(source, np.asarray(back))
        if n == 1:
            assert np.array_equal(np.asarray(out)[80:127, 335:500], source[80:127, 335:500])
    assert keys["pages"][1] == [800, 600]
    before = PdfReader(folder / "before.pdf")
    assert before.attachments
    assert before.metadata is not None
    assert before.metadata.title == "OLD_METADATA_SENTINEL"
    assert "OLD_OCR_SENTINEL" in before.pages[0].extract_text()
    reader = PdfReader(folder / "masked.pdf")
    assert reader.metadata is None
    assert not reader.attachments
    assert all(not page.extract_text() for page in reader.pages)
    for obj in reader.resolved_objects.values():
        assert "OLD_" not in str(obj)
    assert b"OLD_" not in (folder / "masked.pdf").read_bytes()
    assert (
        sum((b["box"][2] - b["box"][0]) * (b["box"][3] - b["box"][1]) for b in keys["patches"])
        < sum(w * h for w, h in keys["pages"]) / 10
    )
    service.export(canonical, req, folder / "current-export.pdf")
    current = p.read_rasters(p.bounded(folder / "current-export.pdf"), keys["pages"])
    masked = p.read_rasters(p.bounded(folder / "masked.pdf"), keys["pages"])
    assert all(np.array_equal(a, b) for a, b in zip(map(np.asarray, current), map(np.asarray, masked), strict=True))


def test_reversible_export_and_restore_of_thirteen_full_pages(tmp_path):
    width, height = 2343, 1661
    color = (32, 88, 177)
    area = [65, 75, 165, 110]
    pages, decisions = [], []
    for number in range(1, 14):
        source = tmp_path / service.page_name(number)
        with Image.new("RGB", (width, height), "white") as image:
            ImageDraw.Draw(image).rectangle((65, 75, 164, 109), fill=color)
            image.save(source)
        raster_sha256 = p.digest(source.read_bytes())
        pages.append(
            {
                "page": number,
                "width": width,
                "height": height,
                "raster_sha256": raster_sha256,
                "ocr_status": "ready",
                "candidates": [],
            }
        )
        decisions.append(
            {
                "page": number,
                "id": f"manual-{number}",
                "raster_sha256": raster_sha256,
                "decision": "accepted",
                "regions": [area],
                "review_kind": "manual",
            }
        )
    review = {"analysis_id": "synthetic", "source_sha256": "synthetic", "pages": pages}
    (tmp_path / "review.json").write_text(json.dumps(review))
    masked, keys, restored = (tmp_path / name for name in ("masked.pdf", "keys.yaml", "restored.pdf"))
    p.create(tmp_path, {**review, "manual_reviewed": list(range(1, 14)), "decisions": decisions}, masked, keys)
    p.restore(masked, keys, restored)
    geometry = json.loads(keys.read_bytes())["pages"]
    assert sum(w * h for w, h in geometry) > 50_000_000
    count = 0
    for count, (redacted, recovered) in enumerate(
        zip(
            p.read_rasters(masked.read_bytes(), geometry), p.read_rasters(restored.read_bytes(), geometry), strict=True
        ),
        1,
    ):
        assert redacted.getpixel((80, 90)) == (0, 0, 0)
        with Image.open(tmp_path / service.page_name(count)) as source:
            assert np.array_equal(np.asarray(source), np.asarray(recovered))
    assert count == 13


def test_union_matches_integer_paint():
    boxes: list[list[float]] = [[1.2, 2.4, 8.2, 10.1], [4, 6, 12, 14], [12, 6, 15, 8]]
    expected = np.zeros((20, 20), dtype=bool)
    actual = expected.copy()
    for box in boxes:
        x, y, r, b = service._clamp(box, 20, 20)
        expected[y:b, x:r] = True
    for x, y, r, b in p.union_boxes(boxes, 20, 20):
        assert not actual[y:b, x:r].any()
        actual[y:b, x:r] = True
    assert np.array_equal(actual, expected)


def test_prepare_uses_canonical_rotation():
    from types import SimpleNamespace

    im = Image.new("RGB", (100, 150), "white")
    ImageDraw.Draw(im).rectangle((10, 10, 30, 40), fill="black")
    with (
        patch.object(raster.subprocess, "run", return_value=SimpleNamespace(stdout=b"Rotate: 90")),
        patch.object(raster, "_orientation_score", return_value=0),
    ):
        result, boxes, transform = raster.prepare(im, [[10, 10, 30, 40]])
    assert transform["orientation_degrees"] == -90
    assert result.size == (150, 100)
    assert len(boxes) == 1
    assert boxes[0][0] >= 0


@pytest.mark.parametrize(
    "case",
    [
        "foreign",
        "changed",
        "version",
        "page",
        "negative",
        "float",
        "outside",
        "dimension",
        "overlap",
        "duplicate",
        "base64",
        "unsafe",
        "alias",
        "duplicate-key",
        "deep",
        "oversize",
        "pixel-budget",
        "patch-count",
        "png-bomb",
        "compressed-bomb",
        "external",
    ],
)
def test_reject_all_or_nothing(fixture, tmp_path, case):
    folder, _ = fixture
    pdf = (folder / "masked.pdf").read_bytes()
    data = json.loads((folder / "keys.yaml").read_bytes())
    first = data["patches"][0]
    raw_keys = None
    if case == "foreign":
        data["masked_sha256"] = "0" * 64
    elif case == "changed":
        pdf += b"changed"
    elif case == "version":
        data["version"] = 2
    elif case == "page":
        first["page"] = 0
    elif case == "negative":
        first["box"][0] = -1
    elif case == "float":
        first["box"][0] = 1.0
    elif case == "outside":
        first["box"][2] = 100000
    elif case == "dimension":
        first["box"][2] -= 1
    elif case in ("overlap", "duplicate"):
        data["patches"].append(copy.deepcopy(first))
    elif case == "base64":
        first["png"] = "!"
    elif case == "unsafe":
        raw_keys = b"!!python/object/apply:os.system [false]"
    elif case == "alias":
        raw_keys = b"a: &x [*x]"
    elif case == "duplicate-key":
        raw_keys = b'{"version":1,"version":1}'
    elif case == "deep":
        raw_keys = b"[" * 2000 + b"]" * 2000
    elif case == "oversize":
        raw_keys = b" " * (p.MAX_KEYS + 1)
    elif case == "pixel-budget":
        data["pages"][0] = [100000, 100000]
    elif case == "patch-count":
        data["patches"] = [first] * (p.MAX_PATCHES + 1)
    elif case == "external":
        first["png"] = "https://invalid.example/secret.png"
    elif case == "png-bomb":
        import base64
        import struct
        import zlib

        raw = bytearray(base64.b64decode(first["png"]))
        raw[16:24] = struct.pack(">II", 100000, 100000)
        raw[29:33] = struct.pack(">I", zlib.crc32(raw[12:29]))
        first["png"] = base64.b64encode(raw).decode()
    elif case == "compressed-bomb":
        import zlib

        writer = PdfWriter(clone_from=io.BytesIO(pdf))
        writer.metadata = None
        obj = cast("Any", writer.pages[0]["/Resources"])["/XObject"]["/Raster"].get_object()
        obj._data = zlib.compress(b"X" * (600 * 800 * 3 + 100))
        buf = io.BytesIO()
        writer.write(buf)
        pdf = buf.getvalue()
        data["masked_sha256"] = p.digest(pdf)
    (tmp_path / "in.pdf").write_bytes(pdf)
    (tmp_path / "in.yaml").write_bytes(raw_keys if raw_keys is not None else json.dumps(data).encode())
    with pytest.raises((ValueError, OSError, Image.DecompressionBombError)):
        p.restore(tmp_path / "in.pdf", tmp_path / "in.yaml", tmp_path / "out.pdf")
    assert not (tmp_path / "out.pdf").exists()
    assert not list(tmp_path.glob(".restore-stage-*"))


def test_invalid_merge_and_unaccepted_conflict(fixture, tmp_path):
    _, (_, review, request) = fixture
    req = copy.deepcopy(request)
    req["decisions"][2]["merged_into"] = "missing"
    with pytest.raises(p.PdfReviewError, match="pdf_region_conflict"):
        service.validate_decisions(review, req)
    req = copy.deepcopy(request)
    req["decisions"][-2]["regions"] = [[0, 0, 550, 450]]
    with pytest.raises(p.PdfReviewError, match="pdf_region_conflict"):
        service.validate_decisions(review, req)
