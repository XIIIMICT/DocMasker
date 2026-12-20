"""Text-preserving workbook from the same corrected OCR blocks; never formulas."""

import hashlib
import io
import re
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.cell.cell import Cell
from openpyxl.styles import Alignment
from openpyxl.utils import get_column_letter

from src.masking.xlsx_manual_money import ManualMoneySelection, manual_money_candidate
from src.pdf_ocr.limits import PdfReviewError

from .service import corrected_pages, validated_merges


def _text(cell: Cell, value: str) -> None:
    # OCR cannot prove numeric semantics. Preserve every lexeme, including 0012,
    # long identifiers, decimal punctuation and strings beginning with '='.
    if len(value) > 32767:
        msg = "pdf_xlsx_cell_limit"
        raise PdfReviewError(msg)
    cell.value = value
    cell.data_type = "s"
    cell.number_format = "@"


def create_xlsx(folder: Path, request: dict) -> bytes:
    pages = corrected_pages(folder, request)
    workbook = Workbook()
    workbook.remove(workbook.active)
    for page in pages:
        sheet = workbook.create_sheet(f"Страница {page['page']}")
        row_index = 1
        for block in page["blocks"]:
            if block["kind"] == "paragraph":
                _text(sheet.cell(row_index, 1), block["text"])
                row_index += 1
                continue
            start = row_index
            for row in block["rows"]:
                for column, value in enumerate(row, start=1):
                    _text(sheet.cell(row_index, column), value)
                    sheet.cell(row_index, column).alignment = Alignment(wrap_text=True, vertical="top")
                    sheet.column_dimensions[get_column_letter(column)].width = 22
                row_index += 1
            for a, b, c, d in validated_merges(block):
                sheet.merge_cells(start_row=start + a, start_column=b + 1, end_row=start + c, end_column=d + 1)
            row_index += 1
        sheet.column_dimensions["A"].width = 45
        sheet.freeze_panes = "A1"
    stream = io.BytesIO()
    workbook.save(stream)
    return stream.getvalue()


_HEADERS = frozenset({"цена, руб.", "стоимость, руб.", "сумма, руб.", "итого, руб.", "ндс, руб."})


def pending_money_hints(source: bytes, pages: list[dict]) -> dict:
    """Offer exact manual ranges, never accepted decisions or inferred locales."""
    workbook = load_workbook(io.BytesIO(source))
    selections = []
    candidates = []
    for page in pages:
        sheet_name = f"Страница {page['page']}"
        row_index = 1
        for block in page["blocks"]:
            if block["kind"] == "paragraph":
                row_index += 1
                continue
            table_rows = block["rows"]
            for column, heading in enumerate(table_rows[0], start=1):
                if " ".join(heading.casefold().split()) not in _HEADERS:
                    continue
                for offset, row in enumerate(table_rows[1:], start=1):
                    value = row[column - 1]
                    # No locale, scale, leading-zero identifiers or long integers
                    # are inferred. Explicit currency text uses ordinary review.
                    if not re.fullmatch(r"(?:0|[1-9][0-9]{0,14})", value):
                        continue
                    selection = ManualMoneySelection(
                        sheet=sheet_name, row=row_index + offset, column=column, value=value, start=0, end=len(value)
                    )
                    candidate = manual_money_candidate(source, workbook, selection)
                    selections.append(selection.model_dump())
                    candidates.append({**candidate, "pdf_import_header": heading})
                    if len(candidates) > 1000:
                        msg = "pdf_candidate_limit"
                        raise PdfReviewError(msg)
            row_index += len(table_rows) + 1
    digest = hashlib.sha256(source).hexdigest()
    return {
        "version": 1,
        "source_sha256": digest,
        "money_review": {
            "source_sha256": digest,
            "manual": selections,
            "decisions": [{"id": item["id"], "decision": "pending"} for item in candidates],
        },
        "candidates": candidates,
    }
