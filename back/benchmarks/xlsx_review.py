"""Compare repeated XLSX previews using synthetic data only, without networking."""

import argparse
import json
from contextlib import nullcontext
from io import BytesIO
from time import perf_counter
from unittest.mock import patch

from openpyxl import Workbook

from src.masking import xlsx_service
from src.masking.review_cache import ReviewCache
from src.masking.rule_based import RuleBasedMasker
from src.masking.schemas import XlsxAssignment


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rows", type=int, default=100)
    args = parser.parse_args()
    workbook = Workbook()
    sheet = workbook.active
    assert sheet is not None
    sheet.title = "Synthetic"
    sheet.append(["Текст", "Комментарий"])
    for number in range(1, args.rows + 1):
        sheet.append(
            [
                f"Иванов Иван Иванович, адрес: г. Москва, ул. Примерная, д. {number}",
                f"Номер записи {number}",
            ]
        )
    output = BytesIO()
    workbook.save(output)
    source = output.getvalue()
    masker = RuleBasedMasker()
    start = perf_counter()
    proposals = xlsx_service.review_xlsx_in_memory(source, masker)["proposals"]
    assert isinstance(proposals, list)
    timings = {"rows": args.rows, "proposals": len(proposals), "detection_ms": (perf_counter() - start) * 1000}
    decisions = [{"id": item["id"], "decision": "pending"} for item in proposals]
    for mode in ["uncached", "cached"]:
        override = patch.object(xlsx_service, "_REVIEW_CACHE", ReviewCache(max_entries=0))
        with override if mode == "uncached" else nullcontext():
            start = perf_counter()
            xlsx_service.review_xlsx_preview_in_memory(source, decisions, masker, masked=True, decorate=False)
            timings[f"{mode}_preview_ms"] = (perf_counter() - start) * 1000
    start = perf_counter()
    xlsx_service.review_xlsx_in_memory(
        source,
        masker,
        [
            XlsxAssignment(sheet="Synthetic", axis="column", index=1, label="address"),
        ],
    )
    timings["assignment_ms"] = (perf_counter() - start) * 1000
    print(json.dumps({key: round(value, 2) for key, value in timings.items()}))


if __name__ == "__main__":
    main()
