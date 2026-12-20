"""Synthetic OCR output remains editable and is never executed as a formula."""

import copy
import io
import json
from typing import Any

import pytest
from docx import Document
from openpyxl import load_workbook

from src.pdf_ocr.limits import PdfReviewError
from src.pdf_to_docx.service import create_docx, sha
from src.pdf_to_docx.xlsx import create_xlsx, pending_money_hints


@pytest.fixture
def review(tmp_path):
    (tmp_path / "source.pdf").write_bytes(b"synthetic-source")
    page = {
        "page": 1,
        "raster_sha256": "a" * 64,
        "status": "ready",
        "blocks": [
            {"kind": "paragraph", "text": "Распознанный текст"},
            {"kind": "table", "rows": [["Цена, руб.", "Код"], ["1250", "0012"], ["200", "=1+1"]]},
        ],
    }
    source: dict[str, Any] = {"analysis_id": "bound", "source_sha256": sha(tmp_path / "source.pdf"), "pages": [page]}
    (tmp_path / "review.json").write_text(json.dumps(source), encoding="utf-8")
    request = copy.deepcopy(source)
    request["pages"][0]["checked"] = True
    return tmp_path, request


def test_exports_keep_user_corrections_as_editable_data(review):
    folder, request = review
    doc = Document(io.BytesIO(create_docx(folder, request)))
    assert doc.paragraphs[0].text == "Распознанный текст"
    assert doc.tables[0].cell(1, 1).text == "0012"
    payload = create_xlsx(folder, request)
    workbook = load_workbook(io.BytesIO(payload), data_only=False)
    sheet = workbook.active
    assert sheet["B3"].value == "0012"
    assert sheet["B4"].value == "=1+1"
    assert sheet["B4"].data_type == "s"
    hints = pending_money_hints(payload, request["pages"])
    assert hints["source_sha256"] == sha_bytes(payload)
    assert [candidate["cell"] for candidate in hints["candidates"]] == ["A3", "A4"]
    assert all(decision["decision"] == "pending" for decision in hints["money_review"]["decisions"])


def sha_bytes(data: bytes) -> str:
    import hashlib

    return hashlib.sha256(data).hexdigest()


def test_export_rejects_unconfirmed_stale_and_hidden_cells(review):
    folder, request = review
    request["pages"][0]["checked"] = False
    with pytest.raises(PdfReviewError, match="pdf_page_unreviewed"):
        create_xlsx(folder, request)
    request["pages"][0]["checked"] = True
    request["source_sha256"] = "0" * 64
    with pytest.raises(PdfReviewError, match="pdf_stale_review"):
        create_docx(folder, request)
    request["source_sha256"] = sha(folder / "source.pdf")
    request["pages"][0]["blocks"][1]["merges"] = [[0, 0, 0, 1]]
    with pytest.raises(PdfReviewError, match="pdf_invalid_table"):
        create_xlsx(folder, request)
