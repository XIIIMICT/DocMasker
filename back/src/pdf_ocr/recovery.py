"""Versioned opt-in PDF pixel patches, processed only in the monitored native child. Keys use the strict JSON subset of YAML 1.2."""

import base64
import hashlib
import io
import itertools
import json
import tempfile
import zlib
from pathlib import Path
from typing import Any, cast

import numpy as np
from PIL import Image
from pypdf import PdfReader

from .limits import PdfReviewError
from .service import _clamp, export, page_name, validate_decisions

MAX_FILE = 128 * 1024**2
MAX_KEYS = 16 * 1024**2
MAX_PIXELS = 10_000_000
MAX_TOTAL = 20_000_000
MAX_PATCH_PIXELS = 2_000_000
MAX_PATCHES = 1000


def require(ok: object, code: str = "pdf_invalid_keys") -> None:
    if not ok:
        raise PdfReviewError(code)


def bounded(path: Path, limit: int = MAX_FILE) -> bytes:
    with Path(path).open("rb") as f:
        data = f.read(limit + 1)
    if len(data) > limit:
        msg = "pdf_recovery_limit"
        raise PdfReviewError(msg)
    return data


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def integer(v: object) -> bool:
    return type(v) is int


def union_boxes(boxes: list[list[float]], width: int, height: int) -> list[list[int]]:
    """Disjoint row bands preserve the exact integer union, never its bounding box."""
    integer_boxes = [_clamp(b, width, height) for b in boxes]
    ys = sorted({v for b in integer_boxes for v in (b[1], b[3])})
    result = []
    for y1, y2 in itertools.pairwise(ys):
        spans = sorted((b[0], b[2]) for b in integer_boxes if b[1] <= y1 and b[3] >= y2)
        merged = []
        for x1, x2 in spans:
            if merged and x1 <= merged[-1][1]:
                merged[-1][1] = max(x2, merged[-1][1])
            else:
                merged.append([x1, x2])
        result.extend([x1, y1, x2, y2] for x1, x2 in merged)
    require(len(result) <= MAX_PATCHES, "pdf_recovery_limit")
    return result


def parse_keys(data: bytes) -> dict[str, Any]:
    require(len(data) <= MAX_KEYS)

    def pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
        obj = {}
        for key, value in items:
            require(key not in obj)
            obj[key] = value
        return obj

    # No YAML tags, aliases, constructors, URLs, external resources or implicit typing.
    require(data.count(b"[") + data.count(b"{") <= 10000)
    try:
        obj = json.loads(data, object_pairs_hook=pairs)
    except (ValueError, RecursionError, UnicodeError):
        msg = "pdf_invalid_keys"
        raise PdfReviewError(msg) from None
    require(type(obj) is dict and set(obj) == {"format", "version", "masked_sha256", "pages", "patches"})
    require(obj["format"] == "kashtanka-pdf-pixel-patches")
    require(type(obj["version"]) is int and obj["version"] == 1)
    return obj


def read_rasters(data: bytes, geometry: list[list[int]]) -> list[Image.Image]:
    require(type(geometry) is list and 1 <= len(geometry) <= 40)
    total = 0
    for g in geometry:
        require(type(g) is list and len(g) == 2 and all(integer(v) and v > 0 for v in g))
        require(g[0] * g[1] <= MAX_PIXELS)
        total += g[0] * g[1]
    require(total <= MAX_TOTAL, "pdf_recovery_limit")
    reader = PdfReader(io.BytesIO(data), strict=True)
    require(len(reader.pages) == len(geometry))
    require(set(cast("Any", reader.trailer["/Root"])) == {"/Type", "/Pages"} and reader.metadata is None)
    images = []
    for page, (w, h) in zip(reader.pages, geometry, strict=False):
        require(set(page) <= {"/Type", "/Parent", "/Resources", "/MediaBox", "/Contents"})
        require(list(page.mediabox) == [0, 0, w * 72 / 200, h * 72 / 200])
        resources = cast("Any", page["/Resources"])
        require(set(resources) == {"/XObject"})
        xs = resources["/XObject"]
        require(set(xs) == {"/Raster"})
        obj = xs["/Raster"].get_object()
        require(
            set(obj)
            == {
                "/Type",
                "/Subtype",
                "/Width",
                "/Height",
                "/ColorSpace",
                "/BitsPerComponent",
                "/Filter",
            }
        )
        require(obj["/Width"] == w and obj["/Height"] == h and obj["/ColorSpace"] == "/DeviceRGB")
        require(obj["/BitsPerComponent"] == 8 and obj["/Filter"] == "/FlateDecode")
        content = cast("Any", page["/Contents"].get_object())
        require(not content)
        expected = f"q {w * 72 / 200:.8f} 0 0 {h * 72 / 200:.8f} 0 0 cm /Raster Do Q".encode()
        require(content._data == expected)  # noqa: SLF001 - inspect encoded bytes without unbounded decompression
        dec = zlib.decompressobj()
        pixels = dec.decompress(obj._data, w * h * 3 + 1)  # noqa: SLF001 - bounded raw stream decoding
        require(len(pixels) == w * h * 3 and dec.eof and not dec.unused_data and not dec.unconsumed_tail)
        images.append(Image.frombytes("RGB", (w, h), pixels))
    return images


def create(review_dir: Path, request: dict[str, Any], masked: Path, keys: Path) -> None:
    review_dir = Path(review_dir)
    review = json.loads(bounded(review_dir / "review.json"))
    require(len(review["pages"]) <= 40 and len(request["decisions"]) <= MAX_PATCHES, "pdf_recovery_limit")
    require(sum(len(d["regions"]) for d in request["decisions"]) <= MAX_PATCHES, "pdf_recovery_limit")
    masks = validate_decisions(review, request)
    payload = {"format": "kashtanka-pdf-pixel-patches", "version": 1, "masked_sha256": "", "pages": [], "patches": []}
    total = patch_pixels = 0
    for p in review["pages"]:
        data = bounded(review_dir / page_name(p["page"]))
        require(digest(data) == p["raster_sha256"])
        w, h = p["width"], p["height"]
        require(integer(w) and integer(h) and 0 < w * h <= MAX_PIXELS)
        total += w * h
        require(total <= MAX_TOTAL, "pdf_recovery_limit")
        with Image.open(io.BytesIO(data)) as im:
            require(im.size == (w, h) and im.mode == "RGB")
            payload["pages"].append([w, h])
            for box in union_boxes(masks.get(p["page"], []), w, h):
                patch_pixels += (box[2] - box[0]) * (box[3] - box[1])
                require(patch_pixels <= MAX_PATCH_PIXELS, "pdf_recovery_limit")
                buf = io.BytesIO()
                im.crop((box[0], box[1], box[2], box[3])).save(buf, format="PNG")
                payload["patches"].append(
                    {
                        "page": p["page"],
                        "box": box,
                        "png": base64.b64encode(buf.getvalue()).decode(),
                    }
                )
    require(len(payload["patches"]) <= MAX_PATCHES, "pdf_recovery_limit")
    require(patch_pixels <= total // 4, "pdf_recovery_limit")
    # Stage both outputs before publishing; no product API or exporter changes.
    require(not Path(masked).exists() and not Path(keys).exists())
    with tempfile.TemporaryDirectory(dir=Path(masked).parent, prefix=".patch-stage-") as tmp:
        target = Path(tmp) / "masked.pdf"
        export(review_dir, request, target)
        pdf = bounded(target)
        payload["masked_sha256"] = digest(pdf)
        encoded = json.dumps(payload, ensure_ascii=True, separators=(",", ":")).encode()
        require(len(encoded) <= MAX_KEYS)
        Path(tmp, "keys.yaml").write_bytes(encoded)
        Path(tmp, "keys.yaml").chmod(0o600)
        try:
            target.replace(masked)
            Path(tmp, "keys.yaml").replace(keys)
        except BaseException:
            Path(masked).unlink(missing_ok=True)
            raise


def restore(masked: Path, keys: Path, destination: Path) -> None:
    require(not Path(destination).exists())
    pdf = bounded(masked)
    payload = parse_keys(bounded(keys, MAX_KEYS))
    require(type(payload["masked_sha256"]) is str)
    if digest(pdf) != payload["masked_sha256"]:
        msg = "pdf_keys_mismatch"
        raise PdfReviewError(msg)
    images = read_rasters(pdf, payload["pages"])
    try:
        patches = payload["patches"]
        require(type(patches) is list and len(patches) <= MAX_PATCHES)
        seen = []
        total = 0
        for p in patches:
            require(type(p) is dict and set(p) == {"page", "box", "png"})
            n, b = p["page"], p["box"]
            require(integer(n) and 1 <= n <= len(images))
            require(type(b) is list and len(b) == 4 and all(integer(v) for v in b))
            w, h = images[n - 1].size
            require(0 <= b[0] < b[2] <= w and 0 <= b[1] < b[3] <= h)
            total += (b[2] - b[0]) * (b[3] - b[1])
            require(total <= MAX_PATCH_PIXELS)
            require(
                not any(
                    n == page and min(b[2], a[2]) > max(b[0], a[0]) and min(b[3], a[3]) > max(b[1], a[1])
                    for page, a in seen
                )
            )
            seen.append((n, b))
            require(type(p["png"]) is str and len(p["png"]) <= MAX_FILE)
            raw = base64.b64decode(p["png"], validate=True)
            with Image.open(io.BytesIO(raw)) as crop:
                require(crop.format == "PNG" and crop.mode == "RGB" and crop.size == (b[2] - b[0], b[3] - b[1]))
                require(not crop.info and getattr(crop, "n_frames", 1) == 1)
                crop.load()
                require(not np.asarray(images[n - 1].crop(b)).any())
                images[n - 1].paste(crop, b)
        require(total <= sum(im.width * im.height for im in images) // 4)
        with tempfile.TemporaryDirectory(dir=Path(destination).parent, prefix=".restore-stage-") as tmp:
            folder = Path(tmp)
            pages = []
            for n, image in enumerate(images, 1):
                file = folder / page_name(n)
                image.save(file)
                pages.append(
                    {
                        "page": n,
                        "width": image.width,
                        "height": image.height,
                        "raster_sha256": digest(file.read_bytes()),
                        "ocr_status": "ready",
                        "candidates": [],
                    }
                )
            review = {"analysis_id": "local", "source_sha256": "local", "pages": pages}
            (folder / "review.json").write_text(json.dumps(review))
            export(folder, {**review, "decisions": []}, folder / "result.pdf")
            bounded(folder / "result.pdf")
            (folder / "result.pdf").replace(destination)
    finally:
        for image in images:
            image.close()
