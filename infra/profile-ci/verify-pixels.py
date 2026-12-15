import json
from pathlib import Path
import sys
from PIL import Image, ImageChops
from pypdf import PdfReader

root = Path(sys.argv[1]) / "pdf"
for directory in sorted(root.iterdir()):
    review = json.loads((directory / "geometry.json").read_text())
    restored = PdfReader(directory / "restored.pdf")
    masked = PdfReader(directory / "masked.pdf")
    assert len(restored.pages) == len(masked.pages) == review["pages"]
    for number, (recovered, exported) in enumerate(zip(restored.pages, masked.pages, strict=True), 1):
        assert len(recovered.images) == len(exported.images) == 1
        assert not recovered.extract_text() and not exported.extract_text()
        with Image.open(directory / f"canonical-{number}.png") as file:
            canonical = file.convert("RGB")
        image = recovered.images[0].image.convert("RGB")
        filtered = exported.images[0].image.convert("RGB")
        assert image.size == filtered.size == canonical.size
        assert ImageChops.difference(canonical, image).getbbox() is None
        changed = ImageChops.difference(canonical, filtered).getbbox()
        assert bool(changed) == (number == review["page"])
        if changed:
            assert filtered.crop(changed).getextrema() == ((0, 0), (0, 0), (0, 0))
            for x1, y1, x2, y2 in review["regions"]:
                x, y = int((x1 + x2) / 2), int((y1 + y2) / 2)
                assert filtered.getpixel((x, y)) == (0, 0, 0)
    print(json.dumps({"profile": directory.name, "pixel_exact_pages": len(restored.pages), "mask_black": True, "text_layer_absent": True}))
