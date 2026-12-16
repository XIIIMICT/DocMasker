"""
Page-local review and fresh raster-only PDF creation.

This module runs only in the bounded processing child. The source PDF is never
cloned. Review identity binds the original bytes, pipeline and canonical pixels.
"""

import hashlib
import json
import math
import zlib
from collections.abc import Callable, Iterable, Iterator
from pathlib import Path
from typing import Any

import numpy as np
import pypdfium2 as pdfium
from PIL import Image, ImageDraw
from pypdf import PdfWriter
from pypdf.generic import (
    DecodedStreamObject,
    DictionaryObject,
    EncodedStreamObject,
    NameObject,
    NumberObject,
)

from .entities import filter_table_spanning_words, find_entities
from .fonts import configure_linux_fonts
from .geometry import bounds, intersect
from .limits import (
    DPI,
    MAX_ARTIFACT_BYTES,
    MAX_CANDIDATES,
    MAX_PAGE_PIXELS,
    MAX_PAGES,
    PIPELINE_VERSION,
    PdfReviewError,
)
from .money import rows
from .raster import prepare
from .tesseract import recognize


def page_name(index: int) -> str:
    return f"page-{index:04d}.png"


def _digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def analyze(
    source: Path,
    output: Path,
    *,
    include_amounts: bool,
    progress: Callable[[int], None],
    runtime_digest: str = "",
    selected_types: tuple[str, ...] | None = None,
    profile_snapshot: dict | None = None,
) -> None:
    labels = selected_types if selected_types is not None else (("amount",) if include_amounts else ())
    source_digest = _digest(source)
    analysis_id = hashlib.sha256(f"{source_digest}:{PIPELINE_VERSION}:{labels}:{runtime_digest}".encode()).hexdigest()
    configure_linux_fonts()
    document = pdfium.PdfDocument(source)
    try:
        if not 1 <= len(document) <= MAX_PAGES:
            msg = "pdf_page_limit"
            raise PdfReviewError(msg)
        pages = []
        total_bytes = total_candidates = 0
        for index in range(len(document)):
            page = document[index]
            width, height = page.get_size()
            if not all(math.isfinite(v) and v > 0 for v in (width, height)):
                msg = "pdf_pixel_limit"
                raise PdfReviewError(msg)
            scale = min(round(width * DPI / 72) / width, round(height * DPI / 72) / height) * (1 - 1e-9)
            if math.ceil(width * scale) * math.ceil(height * scale) > MAX_PAGE_PIXELS:
                msg = "pdf_pixel_limit"
                raise PdfReviewError(msg)
            bitmap = page.render(scale=scale, may_draw_forms=False)
            raw = bitmap.to_pil().convert("RGB")
            image, _, transform = prepare(raw)
            if image.width * image.height > MAX_PAGE_PIXELS:
                msg = "pdf_pixel_limit"
                raise PdfReviewError(msg)
            name = page_name(index + 1)
            image.save(output / name)
            total_bytes += (output / name).stat().st_size
            if total_bytes > MAX_ARTIFACT_BYTES:
                msg = "pdf_artifact_limit"
                raise PdfReviewError(msg)
            scanned = _describe_page(image, output / name, index + 1, labels, transform)
            total_candidates += len(scanned["candidates"])
            if total_candidates > MAX_CANDIDATES:
                msg = "pdf_candidate_limit"
                raise PdfReviewError(msg)
            pages.append(scanned)
            image.close()
            raw.close()
            bitmap.close()
            page.close()
            progress(round((index + 1) / len(document) * 90))
        payload = {
            "analysis_id": analysis_id,
            "source_sha256": source_digest,
            "pipeline_version": PIPELINE_VERSION,
            "include_amounts": "amount" in labels,
            "selected_types": list(labels),
            "pages": pages,
            **({"profile_snapshot": profile_snapshot} if profile_snapshot is not None else {}),
        }
        (output / "review.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    finally:
        document.close()


def _describe_page(
    image: Image.Image, path: Path, number: int, labels: tuple[str, ...], transform: dict
) -> dict[str, Any]:
    raster_hash = _digest(path)
    candidates = []
    words = []
    ambiguous = []
    ocr_status = "not_requested"
    if labels:
        try:
            words = recognize(image, path)
            words, ambiguous = filter_table_spanning_words(words, image)
            # No text on a visibly nonblank raster is not a clean scan.
            ink = float((np.asarray(image.convert("L")) < 180).mean())
            if not words and not ambiguous and ink > 0.0005:
                msg = "pdf_unreadable_page"
                raise PdfReviewError(msg)  # noqa: TRY301 - page-local native failure becomes manual review
            candidates = find_entities(words, image, labels)
            ocr_status = "partial" if ambiguous else "ready"
        except Exception:  # noqa: BLE001 - native failures become explicit manual-review pages
            ocr_status = "error"
    warning_regions = {tuple(_clamp(bounds([word], padding=0), image.width, image.height)) for word in ambiguous}
    for candidate_number, candidate in enumerate(candidates, 1):
        candidate.update(id=f"p{number}-c{candidate_number}", page=number, raster_sha256=raster_hash)
        candidate["regions"] = [_clamp(b, image.width, image.height) for b in candidate["regions"]]
        candidate["box"] = _clamp(candidate["box"], image.width, image.height)
    return {
        "page": number,
        "width": image.width,
        "height": image.height,
        "raster_sha256": raster_hash,
        "ocr_status": ocr_status,
        "ocr_warning_regions": sorted(
            (box for box in warning_regions if box[0] < box[2] and box[1] < box[3]),
            key=lambda box: (box[1], box[0], box[3], box[2]),
        ),
        "transform": transform,
        "candidates": candidates,
        "words": [
            {
                "id": f"p{number}-l{line}-w{word_number}",
                "text": word.text,
                "line": line,
                "box": [word.x, word.y, word.x + word.width, word.y + word.height],
            }
            for line, row in enumerate(rows(words))
            for word_number, word in enumerate(row)
        ],
    }


def rotate_review_page(source: Path, folder: Path, options: dict, progress: Callable[[int], None]) -> None:
    """Derive a review from a private archive and re-read only the selected raster."""
    from .recovery import bounded  # noqa: PLC0415 - existing child-only bounded archive input
    from .recovery_jobs import unpack  # noqa: PLC0415 - avoids a module cycle

    unwrap = options["rotation"]
    number, angle = unwrap["page"], unwrap["angle"]
    transpose = {90: Image.Transpose.ROTATE_270, -90: Image.Transpose.ROTATE_90, 180: Image.Transpose.ROTATE_180}
    if type(number) is not int or type(angle) is not int or angle not in transpose:
        msg = "pdf_invalid_rotation"
        raise PdfReviewError(msg)
    unpack(bounded(source), folder, review=True)
    metadata = folder / "review.json"
    review = json.loads(metadata.read_bytes())
    pages = review["pages"]
    if review["analysis_id"] != unwrap["analysis_id"] or not 1 <= number <= len(pages) <= MAX_PAGES:
        msg = "pdf_stale_review"
        raise PdfReviewError(msg)
    target = pages[number - 1]
    path = folder / page_name(number)
    if target["page"] != number or _digest(path) != target["raster_sha256"]:
        msg = "pdf_stale_review"
        raise PdfReviewError(msg)
    progress(20)
    transform = dict(target["transform"])
    transform["manual_rotation_degrees"] = (transform.get("manual_rotation_degrees", 0) + angle) % 360
    with Image.open(path) as original:
        if original.mode != "RGB" or original.size != (target["width"], target["height"]):
            msg = "pdf_stale_review"
            raise PdfReviewError(msg)
        if original.width * original.height > MAX_PAGE_PIXELS:
            msg = "pdf_pixel_limit"
            raise PdfReviewError(msg)
        image = original.transpose(transpose[angle])
    with image:
        image.save(path)
        scanned = _describe_page(image, path, number, tuple(review["selected_types"]), transform)
    if scanned["ocr_status"] == "error":
        msg = "pdf_rotation_ocr_failed"
        raise PdfReviewError(msg)
    scanned["manual_review_required"] = True
    pages[number - 1] = scanned
    if sum(len(page["candidates"]) for page in pages) > MAX_CANDIDATES:
        msg = "pdf_candidate_limit"
        raise PdfReviewError(msg)
    review["analysis_id"] = hashlib.sha256(
        f"{review['analysis_id']}:rotate:{number}:{angle}:{scanned['raster_sha256']}:{options['runtime_digest']}".encode()
    ).hexdigest()
    updated_metadata = json.dumps(review, ensure_ascii=False).encode()
    if len(updated_metadata) + sum((folder / page_name(p["page"])).stat().st_size for p in pages) > MAX_ARTIFACT_BYTES:
        msg = "pdf_artifact_limit"
        raise PdfReviewError(msg)
    metadata.write_bytes(updated_metadata)
    progress(90)


def _clamp(box: list[float], width: int, height: int) -> list[int]:
    return [
        max(0, math.floor(box[0])),
        max(0, math.floor(box[1])),
        min(width, math.ceil(box[2])),
        min(height, math.ceil(box[3])),
    ]


def validate_decisions(review: dict[str, Any], request: dict[str, Any]) -> dict[int, list[list[float]]]:
    if request.get("analysis_id") != review["analysis_id"] or request.get("source_sha256") != review["source_sha256"]:
        msg = "pdf_stale_review"
        raise PdfReviewError(msg)
    active = review.get("selected_types")
    if active is not None and request.get("selected_types") != active:
        msg_0 = "pdf_stale_review"
        raise PdfReviewError(msg_0)
    candidates = {c["id"]: c for p in review["pages"] for c in p["candidates"]}
    decisions = request.get("decisions", [])
    if not isinstance(decisions, list) or len(decisions) > MAX_CANDIDATES:
        msg = "pdf_invalid_decisions"
        raise PdfReviewError(msg)
    indexed = {d.get("id"): d for d in decisions if isinstance(d, dict)}
    if len(indexed) != len(decisions) or not set(candidates) <= indexed.keys():
        msg = "pdf_invalid_decisions"
        raise PdfReviewError(msg)
    pages = {p["page"]: p for p in review["pages"]}
    manual_pages = request.get("manual_reviewed", [])
    if not isinstance(manual_pages, list) or any(type(p) is not int or p not in pages for p in manual_pages):
        msg = "pdf_invalid_decisions"
        raise PdfReviewError(msg)
    for page in review["pages"]:
        if (page["ocr_status"] != "ready" or page.get("manual_review_required")) and page["page"] not in manual_pages:
            msg = "pdf_page_unreviewed"
            raise PdfReviewError(msg)
    accepted: dict[int, list[list[float]]] = {}
    rejected: dict[int, list[list[float]]] = {}
    accepted_owners = []
    for identifier, decision in indexed.items():
        original = candidates.get(identifier)
        page = pages.get(decision.get("page"))
        if not page or decision.get("raster_sha256") != page["raster_sha256"]:
            msg = "pdf_stale_review"
            raise PdfReviewError(msg)
        if active is not None and (
            decision.get("label") not in active
            or (original and decision.get("label") != original.get("label") and decision.get("review_kind") != "manual")
        ):
            msg_0 = "pdf_invalid_decisions"
            raise PdfReviewError(msg_0)
        status = decision.get("decision")
        if status not in ("accepted", "rejected"):
            msg = "pdf_unresolved"
            raise PdfReviewError(msg)
        regions = decision.get("regions")
        if not isinstance(regions, list) or not 1 <= len(regions) <= 100:
            msg = "pdf_invalid_region"
            raise PdfReviewError(msg)
        for box in regions:
            if (
                not isinstance(box, list)
                or len(box) != 4
                or any(type(v) not in (int, float) or not math.isfinite(v) for v in box)
                or not 0 <= box[0] < box[2] <= page["width"]
                or not 0 <= box[1] < box[3] <= page["height"]
            ):
                msg = "pdf_invalid_region"
                raise PdfReviewError(msg)
        if original:
            if decision["page"] != original["page"]:
                msg = "pdf_stale_review"
                raise PdfReviewError(msg)
            if regions != original["regions"] and decision.get("review_kind") != "manual":
                msg = "pdf_invalid_region"
                raise PdfReviewError(msg)
        elif (
            not isinstance(identifier, str)
            or not identifier.startswith("manual-")
            or decision.get("review_kind") != "manual"
        ):
            msg = "pdf_invalid_decisions"
            raise PdfReviewError(msg)
    # A covering mask is explicit, source-bound and contains every replaced region.
    # Flattened ownership avoids cycles and ambiguous nested replacement decisions.
    for identifier, decision in indexed.items():
        owner = decision.get("merged_into")
        if owner is None:
            continue
        parent = indexed.get(owner) if isinstance(owner, str) else None
        if (
            not parent
            or owner == identifier
            or parent.get("merged_into") is not None
            or decision["decision"] != "accepted"
            or parent["decision"] != "accepted"
            or parent.get("review_kind") != "manual"
            or len(parent["regions"]) != 1
            or parent["page"] != decision["page"]
            or not all(
                parent["regions"][0][0] <= b[0]
                and parent["regions"][0][1] <= b[1]
                and parent["regions"][0][2] >= b[2]
                and parent["regions"][0][3] >= b[3]
                for b in decision["regions"]
            )
        ):
            msg = "pdf_region_conflict"
            raise PdfReviewError(msg)
    for identifier, decision in indexed.items():
        if decision.get("merged_into") is not None:
            continue
        page = pages[decision["page"]]
        regions = decision["regions"]
        status = decision["decision"]
        target = accepted if status == "accepted" else rejected
        target.setdefault(page["page"], []).extend(regions)
        if status == "accepted":
            if any(
                owner != identifier
                and number == page["page"]
                and any(intersect(a, b) > 0 for a in regions for b in other)
                for number, owner, other in accepted_owners
            ):
                msg_1 = "pdf_region_conflict"
                raise PdfReviewError(msg_1)
            accepted_owners.append((page["page"], identifier, regions))
    # Refuse silently blackening an independently rejected control occurrence.
    for page, regions in accepted.items():
        if any(intersect(a, b) > 0 for a in regions for b in rejected.get(page, [])):
            msg = "pdf_region_conflict"
            raise PdfReviewError(msg)
    return accepted


def export(review_dir: Path, request: dict[str, Any], destination: Path) -> None:
    review = json.loads((review_dir / "review.json").read_bytes())
    masks = validate_decisions(review, request)

    def pages() -> Iterator[Image.Image]:
        for metadata in review["pages"]:
            number = metadata["page"]
            source = review_dir / page_name(number)
            if _digest(source) != metadata["raster_sha256"]:
                msg = "pdf_stale_review"
                raise PdfReviewError(msg)
            with Image.open(source) as raw, raw.convert("RGB") as image:
                draw = ImageDraw.Draw(image)
                for box in masks.get(number, []):
                    x1, y1, x2, y2 = _clamp(box, image.width, image.height)
                    draw.rectangle((x1, y1, x2 - 1, y2 - 1), fill="black")
                yield image

    write_rasters(pages(), destination)


def write_rasters(images: Iterable[Image.Image], destination: Path) -> None:
    """Keep only the compressed PDF objects plus the current decoded page."""
    writer = PdfWriter()
    writer.metadata = None
    stored = 0
    for image in images:
        width, height = image.size
        stream = EncodedStreamObject()
        # A fresh lossless RGB stream: no original PDF object survives.
        stream._data = zlib.compress(image.tobytes())  # noqa: SLF001 - pypdf's encoded-stream construction API
        stored += len(stream._data)  # noqa: SLF001
        if stored > MAX_ARTIFACT_BYTES:
            msg = "pdf_artifact_limit"
            raise PdfReviewError(msg)
        stream.update(
            {
                NameObject("/Type"): NameObject("/XObject"),
                NameObject("/Subtype"): NameObject("/Image"),
                NameObject("/Width"): NumberObject(width),
                NameObject("/Height"): NumberObject(height),
                NameObject("/ColorSpace"): NameObject("/DeviceRGB"),
                NameObject("/BitsPerComponent"): NumberObject(8),
                NameObject("/Filter"): NameObject("/FlateDecode"),
            }
        )
        physical_width, physical_height = width * 72 / DPI, height * 72 / DPI
        page = writer.add_blank_page(physical_width, physical_height)
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/XObject"): DictionaryObject({NameObject("/Raster"): writer._add_object(stream)})}  # noqa: SLF001 - pypdf stream construction
        )
        content = DecodedStreamObject()
        content.set_data(f"q {physical_width:.8f} 0 0 {physical_height:.8f} 0 0 cm /Raster Do Q".encode("ascii"))
        page[NameObject("/Contents")] = writer._add_object(content)  # noqa: SLF001
    with destination.open("wb") as out:
        writer.write(out)
    writer.close()
    if destination.stat().st_size > MAX_ARTIFACT_BYTES:
        destination.unlink()
        msg = "pdf_artifact_limit"
        raise PdfReviewError(msg)
