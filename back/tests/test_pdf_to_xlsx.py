"""Separate XLSX builder acceptance, including actual legacy money review."""

import hashlib
import io

import pytest
from openpyxl import load_workbook
from test_pdf_to_docx import bound_review

from src.masking.rule_based import RuleBasedMasker
from src.masking.xlsx_money_export import MoneyExportReview
from src.masking.xlsx_service import apply_xlsx_review_in_memory, review_xlsx_in_memory, unmask_xlsx_in_memory
from src.pdf_ocr.limits import PdfReviewError
from src.pdf_to_docx.xlsx import create_xlsx, pending_money_hints


def test_xlsx_preserves_text_zeros_and_never_executes_formulas(tmp_path):
    request = bound_review(
        tmp_path,
        [
            {
                "kind": "table",
                "rows": [
                    ["Код", "Текст"],
                    ["001250", '=HYPERLINK("https://example.test")'],
                    ["20", "+123"],
                    ["1,250", "12345678901234567890"],
                ],
            }
        ],
    )
    source = create_xlsx(tmp_path, request)
    workbook = load_workbook(io.BytesIO(source), data_only=False)
    assert workbook.sheetnames == ["Страница 1"]
    assert workbook.active["A2"].value == "001250"
    assert workbook.active["B2"].value.startswith("=")
    assert all(cell.data_type == "s" for row in workbook.active for cell in row if cell.value is not None)
    assert workbook.active["B4"].value == "12345678901234567890"


def test_xlsx_keeps_recognized_header_merges_and_cell_addresses(tmp_path):
    request = bound_review(
        tmp_path,
        [
            {
                "kind": "table",
                "rows": [["Стоимость, руб.", ""], ["Цена", "Итого"], ["001250", "2500"]],
                "merges": [[0, 0, 0, 1]],
            }
        ],
    )
    book = load_workbook(io.BytesIO(create_xlsx(tmp_path, request)))
    assert str(next(iter(book.active.merged_cells.ranges))) == "A1:B1"
    assert book.active["A3"].value == "001250"
    assert book.active["B3"].value == "2500"
    assert book.active["A3"].data_type == "s"
    assert book.active["B3"].alignment.wrap_text is True


@pytest.mark.parametrize(
    "merges", [None, "A1:B1", [[True, 0, 0, 1]], [[0, 0, 2, 1]], [[0, 0, 0, 1], [0, 0, 0, 1]], [[0, 0, 0, 0]]]
)
def test_invalid_or_overlapping_header_merges_are_rejected(tmp_path, merges):
    request = bound_review(tmp_path, [{"kind": "table", "rows": [["Текст", ""], ["0012", "1250"]], "merges": merges}])
    with pytest.raises(PdfReviewError, match="pdf_invalid_table"):
        create_xlsx(tmp_path, request)


def test_merge_cannot_hide_a_nonempty_cell(tmp_path):
    request = bound_review(
        tmp_path, [{"kind": "table", "rows": [["Текст", "Исходное значение"]], "merges": [[0, 0, 0, 1]]}]
    )
    with pytest.raises(PdfReviewError, match="pdf_invalid_table"):
        create_xlsx(tmp_path, request)


def test_existing_xlsx_reviewer_does_not_infer_pure_numeric_text_price(tmp_path):
    request = bound_review(tmp_path, [{"kind": "table", "rows": [["Цена, руб.", "Количество"], ["1250", "20"]]}])
    source = create_xlsx(tmp_path, request)
    report = review_xlsx_in_memory(source, RuleBasedMasker.for_labels(["amount"]), include_amounts=True)
    # This documents the actual handoff limit; the panel visibly requires manual
    # monetary assignment rather than promising automatic price detection.
    money = report["money_review"]
    assert isinstance(money, dict)
    assert money["candidates"] == []
    workbook = load_workbook(io.BytesIO(source))
    assert workbook.active["A2"].value == "1250"
    assert workbook.active["B2"].value == "20"
    context = pending_money_hints(source, request["pages"])
    assert context["source_sha256"] == hashlib.sha256(source).hexdigest()
    assert [item["cell"] for item in context["candidates"]] == ["A2"]
    assert context["money_review"]["decisions"][0]["decision"] == "pending"
    review = MoneyExportReview.model_validate(context["money_review"])
    masker = RuleBasedMasker.for_labels(["amount"])
    with pytest.raises(ValueError, match=r".+"):
        apply_xlsx_review_in_memory(source, [], masker, money_review=review)
    review.decisions[0].decision = "accepted"
    masked, keys, _ = apply_xlsx_review_in_memory(source, [], masker, money_review=review)
    masked_book = load_workbook(io.BytesIO(masked))
    assert masked_book.active["A2"].value.startswith("[AMOUNT_")
    assert masked_book.active["B2"].value == "20"
    restored = unmask_xlsx_in_memory(masked, {}, keys_yaml=keys.to_yaml())
    restored_book = load_workbook(io.BytesIO(restored))
    assert restored_book.active["A2"].value == "1250"
    assert restored_book.active["A2"].data_type == "s"
    assert restored_book.active["B2"].value == "20"


def test_xlsx_reuses_source_binding_acknowledgement_and_cell_limit(tmp_path):
    request = bound_review(tmp_path, [{"kind": "paragraph", "text": "x" * 32768}])
    with pytest.raises(PdfReviewError, match="pdf_xlsx_cell_limit"):
        create_xlsx(tmp_path, request)


def test_hints_exclude_quantity_ids_locale_scale_and_bind_equal_occurrences(tmp_path):
    request = bound_review(
        tmp_path,
        [
            {
                "kind": "table",
                "rows": [
                    ["Цена, руб.", "Количество", "Код", "Цена, тыс. руб."],
                    ["1250", "20", "1250", "1250"],
                    ["1250", "20", "001250", "1250"],
                    ["001250", "20", "20", "1250"],
                    ["1,250", "20", "20", "1250"],
                ],
            }
        ],
    )
    source = create_xlsx(tmp_path, request)
    context = pending_money_hints(source, request["pages"])
    assert [item["cell"] for item in context["candidates"]] == ["A2", "A3"]
    assert len({item["id"] for item in context["candidates"]}) == 2
    assert all(item["decision"] == "pending" for item in context["money_review"]["decisions"])
    payload = MoneyExportReview.model_validate(context["money_review"])
    payload.source_sha256 = "0" * 64
    with pytest.raises(ValueError, match=r".+"):
        apply_xlsx_review_in_memory(source, [], RuleBasedMasker.for_labels(["amount"]), money_review=payload)
    request["pages"][0]["blocks"][0]["text"] = "Исправлено"
    request["pages"][0]["checked"] = False
    with pytest.raises(PdfReviewError, match="pdf_page_unreviewed"):
        create_xlsx(tmp_path, request)
