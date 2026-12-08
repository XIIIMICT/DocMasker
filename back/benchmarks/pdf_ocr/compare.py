"""Isolated OCR quality, elapsed-time and process-tree RSS comparison."""

import argparse
import contextlib
import hashlib
import json
import os
import subprocess
import sys
import time
from decimal import Decimal
from pathlib import Path

import psutil
import pypdfium2 as pdfium

from src.pdf_ocr.geometry import iou
from src.pdf_ocr.money import find_amounts
from src.pdf_ocr.raster import prepare


def worker(engine: str, root: Path) -> None:
    # Library chatter and OCR content are not diagnostic logs. Only aggregate
    # progress leaves this process; private recognition output is an artifact.
    with Path(os.devnull).open("w") as silent, contextlib.redirect_stdout(silent), contextlib.redirect_stderr(silent):
        from engines import Paddle, Tesseract  # noqa: PLC0415 - engine imports are isolated and their stdout suppressed

        started = time.monotonic()
        model = Paddle() if engine == "paddle" else Tesseract()
        startup = time.monotonic() - started
        public = os.getenv("PDF_OCR_PUBLIC") == "1"
        pages = json.loads((root / ("public-truth.private.json" if public else "synthetic/truth.json")).read_text())
        prefix = f"public-{engine}" if public else engine
        outputs = []
        for page in pages:
            t = time.monotonic()
            document = (
                pdfium.PdfDocument(root / page["source"])
                if public
                else pdfium.PdfDocument(root / "synthetic" / f"{page['id']}.pdf")
            )
            source_page = document[page.get("source_page", 1) - 1]
            width, height = source_page.get_size()
            scale = min(round(width * 200 / 72) / width, round(height * 200 / 72) / height) * (1 - 1e-9)
            image = source_page.render(scale=scale, may_draw_forms=False).to_pil()
            boxes = [
                [
                    b[0] * image.width / page["width"],
                    b[1] * image.height / page["height"],
                    b[2] * image.width / page["width"],
                    b[3] * image.height / page["height"],
                ]
                for b in [x["box"] for x in page["truth"]]
            ]
            image, truth_boxes, transform = prepare(image, boxes)
            if public:
                truth_boxes = [x["box"] for x in page["truth"]]
            candidates = []
            error = None
            try:
                words, cells = model.recognize(image, table=public or page["kind"] == "estimate")
                candidates = find_amounts(words, image, cell_boxes=cells)
            except Exception as exc:  # noqa: BLE001 - record page failure instead of silently dropping a benchmark page
                error = type(exc).__name__
            elapsed = time.monotonic() - t
            truth = [{**entry, "box": box} for entry, box in zip(page["truth"], truth_boxes, strict=False)]
            outputs.append(
                {
                    "id": page["id"],
                    "kind": page["kind"],
                    "partial_roi": public,
                    "truth": truth,
                    "candidates": candidates,
                    "error_type": error,
                    "seconds": elapsed,
                    "raster_sha256": hashlib.sha256(image.tobytes()).hexdigest(),
                    "transform": transform,
                }
            )
            (root / f"{prefix}.private.json").write_text(
                json.dumps({"engine": engine, "startup_seconds": startup, "pages": outputs}, ensure_ascii=False)
            )
            document.close()
            print(f"{prefix}: {len(outputs)}/{len(pages)} pages", file=sys.__stdout__, flush=True)


def score(result: dict) -> dict:
    misses = false = digit = roles = correct = 0
    for page in result["pages"]:
        candidates = page["candidates"]
        if page.get("partial_roi"):
            candidates = [c for c in candidates if any(iou(t["box"], c["box"]) > 0.15 for t in page["truth"])]
        used = set()
        for truth in page["truth"]:
            matches = [(iou(truth["box"], c["box"]), i, c) for i, c in enumerate(candidates) if i not in used]
            match = max(matches, default=(0, -1, None), key=lambda x: x[0])
            if match[0] < 0.35 or match[2] is None:
                misses += 1
                continue
            _, idx, candidate = match
            used.add(idx)
            if candidate["value"] is None or Decimal(candidate["value"]) != Decimal(truth["value"]):
                digit += 1
                misses += 1
                continue
            correct += 1
            if candidate["role"] != truth["role"]:
                roles += 1
        false += len(candidates) - len(used)
    return {
        "pages": len(result["pages"]),
        "truth": sum(len(p["truth"]) for p in result["pages"]),
        "correct_values": correct,
        "missed": misses,
        "false_candidates": false,
        "wrong_digits": digit,
        "wrong_roles": roles,
        "page_errors": sum(p["error_type"] is not None for p in result["pages"]),
        "seconds": sum(p["seconds"] for p in result["pages"]),
        "startup_seconds": result["startup_seconds"],
    }


def run(engine: str, root: Path) -> None:
    env = {
        **os.environ,
        "OMP_NUM_THREADS": "2",
        "OPENBLAS_NUM_THREADS": "2",
        "PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK": "True",
        "TESSDATA_PREFIX": str(root / "tessdata"),
    }
    process = subprocess.Popen(  # noqa: S603 - fixed worker module, no shell
        [sys.executable, __file__, "--worker", engine, str(root)], env=env
    )
    peak = 0
    started = time.monotonic()
    failure = None
    while process.poll() is None:
        try:
            parent = psutil.Process(process.pid)
            tree = [parent, *parent.children(recursive=True)]
            rss = sum(p.memory_info().rss for p in tree if p.is_running())
            peak = max(peak, rss)
            if rss > 4 * 1024**3 or time.monotonic() - started > 1200:
                failure = "memory_limit" if rss > 4 * 1024**3 else "time_limit"
                for child in tree[::-1]:
                    with contextlib.suppress(psutil.Error):
                        child.kill()
        except psutil.Error:
            pass
        time.sleep(0.05)
    prefix = f"public-{engine}" if os.getenv("PDF_OCR_PUBLIC") == "1" else engine
    output = root / f"{prefix}.private.json"
    if output.exists():
        result = json.loads(output.read_text())
        summary = score(result)
    else:
        summary: dict = {"pages": 0}
    summary.update(
        engine=engine,
        exit_code=process.returncode,
        failure=failure,
        peak_process_tree_rss_mib=round(peak / 1024**2, 1),
        wall_seconds=time.monotonic() - started,
    )
    (root / f"{prefix}.summary.json").write_text(json.dumps(summary, indent=2))
    print(json.dumps(summary), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--worker", action="store_true")
    parser.add_argument("engine", choices=["tesseract", "paddle"])
    parser.add_argument("root", type=Path)
    args = parser.parse_args()
    (worker if args.worker else run)(args.engine, args.root)
