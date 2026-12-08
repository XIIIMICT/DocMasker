"""Verify actual browser output against canonical pixels and reviewed regions."""

import argparse
import json
import math
from pathlib import Path
from typing import Any, cast

import numpy as np
import pypdfium2 as pdfium
from PIL import Image, ImageDraw
from pypdf import PdfReader
from pypdf.generic import IndirectObject

MARKER = b"SYNTHETIC_OLD_OCR_SECRET_486230"


def verify(folder: Path, source: Path) -> dict:
    review = json.loads((folder / "review.private.json").read_bytes())
    request = json.loads((folder / "decisions.private.json").read_bytes())
    output = folder / "acceptance-after.pdf"
    reader = PdfReader(output)
    original = PdfReader(source)
    assert MARKER.decode() in original.pages[1].extract_text()
    assert original.attachments
    assert original.metadata
    assert len(reader.pages) == 3
    assert reader.metadata is None
    assert not reader.attachments
    assert set(cast("Any", reader.trailer["/Root"])) == {"/Type", "/Pages"}
    controls = 0
    for metadata, page in zip(review["pages"], reader.pages, strict=True):
        with Image.open(folder / f"canonical-{metadata['page']}.png") as raw:
            image = raw.convert("RGB")
        base = np.asarray(image).copy()
        draw = ImageDraw.Draw(image)
        for item in request["decisions"]:
            if item["page"] != metadata["page"] or item["decision"] != "accepted":
                continue
            for b in item["regions"]:
                x1, y1, x2, y2 = math.floor(b[0]), math.floor(b[1]), math.ceil(b[2]), math.ceil(b[3])
                draw.rectangle((x1, y1, x2 - 1, y2 - 1), fill="black")
        resource = cast("Any", page["/Resources"])["/XObject"]
        assert len(resource) == 1
        assert "/Font" not in cast("Any", page["/Resources"])
        stream = resource["/Raster"].get_object()
        actual = np.frombuffer(stream.get_data(), dtype=np.uint8).reshape((metadata["height"], metadata["width"], 3))
        assert np.array_equal(actual, np.asarray(image)), "Pixel mask differs from reviewed canonical geometry"
        for item in request["decisions"]:
            if item["page"] == 1 and item["decision"] == "rejected":
                for b in item["regions"]:
                    x1, y1, x2, y2 = map(int, b)
                    assert np.array_equal(actual[y1:y2, x1:x2], base[y1:y2, x1:x2])
                controls += 1
        image.close()
    count = 0
    for generation, objects in reader.xref.items():
        for identifier in objects:
            if not identifier:
                continue
            obj = reader.get_object(IndirectObject(identifier, generation, reader))
            if hasattr(obj, "get_data"):
                assert MARKER not in cast("Any", obj).get_data()
                count += 1
    assert MARKER not in output.read_bytes()
    source_images = [cast("Any", p["/Resources"])["/XObject"] for p in original.pages]
    for images in source_images:
        for image in images.values():
            encoded = image.get_object()._data  # noqa: SLF001 - compare original encoded streams, not its visible pixels
            assert encoded not in output.read_bytes(), "Original encoded image copied"
    document = pdfium.PdfDocument(output)
    for index, page in enumerate(document):
        bitmap = page.render(scale=1)
        image = bitmap.to_pil()
        image.thumbnail((1000, 900))
        image.save(folder / f"result-page-{index + 1}.png")
        image.close()
        bitmap.close()
        page.close()
    document.close()
    return {
        "pages": 3,
        "pixel_equality": True,
        "independent_control_regions": controls,
        "streams_inspected": count,
        "original_hidden_marker_present": True,
        "output_hidden_marker_absent": True,
        "metadata_absent": True,
        "attachments_absent": True,
        "original_encoded_images_not_copied": True,
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("folder", type=Path)
    p.add_argument("source", type=Path)
    a = p.parse_args()
    result = verify(a.folder, a.source)
    (a.folder / "pixel-structure-verification.json").write_text(json.dumps(result, indent=2))
    print(json.dumps(result))
