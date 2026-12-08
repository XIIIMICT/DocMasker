"""
Replay a synthetic OCR snapshot: compare physical cells and real XLSX output.

Input is the 24-page generate.py corpus recognized once, with words, canonical
rasters, transformed truth and baseline blocks. No working documents or logging
of cell contents. Outputs belong in a private directory outside the repository.
"""

import argparse
import copy
import io
import json
import resource
import tempfile
import time
from decimal import Decimal, InvalidOperation
from pathlib import Path

from openpyxl import load_workbook
from PIL import Image

from src.pdf_ocr.geometry import Word
from src.pdf_ocr.money import _role
from src.pdf_to_docx.layout import reconstruct
from src.pdf_to_docx.service import sha
from src.pdf_to_docx.xlsx import create_xlsx


def quality(pages: list[dict]) -> dict:
    expected = missing = values = roles = 0
    for page in pages:
        if page["kind"] != "estimate":
            continue
        for truth in page["truth"][:12]:
            expected += 1
            x = (truth["box"][0] + truth["box"][2]) / 2
            y = (truth["box"][1] + truth["box"][3]) / 2
            choices = [
                (block, cell)
                for block in page["blocks"]
                if block["kind"] == "table"
                for cell in block.get("source_cells", [])
                if cell["box"][0] <= x < cell["box"][2] and cell["box"][1] <= y < cell["box"][3]
            ]
            if len(choices) != 1:
                missing += 1
                continue
            block, cell = choices[0]
            text = block["rows"][cell["row"]][cell["column"]]
            try:
                number = Decimal(text.replace(" ", "").replace("\u00a0", "").replace(",", ".").replace("−", "-"))
            except InvalidOperation:
                number = None
            values += number != Decimal(truth["value"])
            header = " ".join(
                row[cell["column"]]
                for row in block["rows"][: cell["row"]]
                if not any(char.isdigit() for char in row[cell["column"]])
            )
            roles += _role(header) != truth["role"]
    return {
        "expected_table_amounts": expected,
        "unassigned": missing,
        "wrong_values": values,
        "wrong_columns_or_roles": roles,
    }


def workbook(pages: list[dict], destination: Path) -> int:
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        (root / "source.pdf").write_bytes(b"synthetic-replay-source")
        review: dict = {
            "analysis_id": "synthetic-replay",
            "source_sha256": sha(root / "source.pdf"),
            "pages": [
                {"page": number, "raster_sha256": str(number), "status": "ready", "blocks": page["blocks"]}
                for number, page in enumerate(pages, 1)
            ],
        }
        (root / "review.json").write_text(json.dumps(review))
        request = copy.deepcopy(review)
        for page in request["pages"]:
            page["checked"] = True
        data = create_xlsx(root, request)
    destination.write_bytes(data)
    output = load_workbook(io.BytesIO(data))
    checked = 0
    for sheet, page in zip(output, pages, strict=True):
        offset = 1
        for block in page["blocks"]:
            rows = block["rows"] if block["kind"] == "table" else [[block["text"]]]
            for r, row in enumerate(rows):
                for col, value in enumerate(row, 1):
                    cell = sheet.cell(offset + r, col)
                    assert cell.value == (value or None)
                    if value:
                        assert cell.data_type == "s"
                    checked += 1
            offset += len(rows) + (block["kind"] == "table")
    return checked


def main(source: Path, output: Path) -> None:
    output.mkdir(mode=0o700, parents=True, exist_ok=True)
    baseline = json.loads(source.read_text())
    changed = copy.deepcopy(baseline)
    started = time.monotonic()
    for page in changed:
        with Image.open(source.parent / f"{page['id']}-canonical.png") as image:
            page["blocks"], page["warnings"] = reconstruct(
                [Word(**word) for word in page["words"]], image, include_sources=True
            )
    layout_seconds = time.monotonic() - started
    cells_before = workbook(baseline, output / "before.xlsx")
    cells_after = workbook(changed, output / "after.xlsx")
    report = {
        "pages": len(changed),
        "baseline": quality(baseline),
        "current": quality(changed),
        "exported_cells_checked_before": cells_before,
        "exported_cells_checked_after": cells_after,
        "layout_seconds": layout_seconds,
        "process_peak_rss_bytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        * (1 if __import__("sys").platform == "darwin" else 1024),
        "ocr_reused_identically": True,
        "native_ocr_seconds_from_baseline": sum(page["seconds"] for page in baseline),
    }
    (output / "summary.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("output", type=Path)
    arguments = parser.parse_args()
    main(arguments.snapshot, arguments.output)
