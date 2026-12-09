"""Synthetic crop batches keep page-local word coordinates and empty slots."""

import subprocess

import pytest
from PIL import Image

from src.pdf_ocr import tesseract


def test_cache_identity_changes_with_native_retry_policy(monkeypatch):
    from src.pdf_ocr import runtime

    current = runtime.digest()
    monkeypatch.setattr(runtime, "OCR_POLICY_VERSION", "synthetic-previous-policy")
    assert runtime.digest() != current


def test_batch_routes_each_word_by_page_number_including_blank_crops(tmp_path, monkeypatch):
    calls = []

    def run(path, psm, timeout) -> bytes:
        calls.append((path.read_text().splitlines(), psm, timeout))
        return (
            b"level\tpage_num\tleft\ttop\twidth\theight\tconf\ttext\n"
            b"5\t1\t2\t3\t12\t8\t90\t1250\n"
            b"1\t2\t0\t0\t0\t0\t-1\t\n"
            b"5\t3\t7\t4\t13\t9\t91\t250\n"
        )

    monkeypatch.setattr(tesseract, "_run_ocr", run)
    batches = tesseract._ocr_batch([Image.new("RGB", (40, 40), "white") for _ in range(3)], tmp_path, 7, 4)
    assert len(calls) == 1
    assert len(calls[0][0]) == 3
    assert calls[0][1] == 7
    assert 0 < calls[0][2] <= 4
    assert [[w.text for w in group] for group in batches] == [["1250"], [], ["250"]]
    assert batches[2][0].x == 7
    assert batches[2][0].y == 4


def test_batch_rejects_an_unbound_tsv_page(tmp_path, monkeypatch):
    monkeypatch.setattr(
        tesseract,
        "_run_ocr",
        lambda *_: b"level\tpage_num\tleft\ttop\twidth\theight\tconf\ttext\n5\t2\t0\t0\t1\t1\t90\t1\n",
    )
    with pytest.raises(ValueError, match="page"):
        tesseract._ocr_batch([Image.new("RGB", (40, 40))], tmp_path, 7, 4)


def test_batch_never_starts_after_its_deadline(tmp_path, monkeypatch):
    clock = iter([0, 5])
    monkeypatch.setattr(tesseract.time, "monotonic", lambda: next(clock))
    monkeypatch.setattr(tesseract, "_run_ocr", lambda *_: pytest.fail("OCR must not run"))
    with pytest.raises(subprocess.TimeoutExpired):
        tesseract._ocr_batch([Image.new("RGB", (40, 40))], tmp_path, 7, 4)


def test_empty_batch_needs_no_process(tmp_path, monkeypatch):
    monkeypatch.setattr(tesseract, "_run_ocr", lambda *_: pytest.fail("OCR must not run"))
    assert tesseract._ocr_batch([], tmp_path, 7, 4) == []


@pytest.mark.parametrize(("count", "pixels"), [(65, 1), (1, 10_000_001), (5, 10_000_000)])
def test_batch_bounds_are_checked_before_images_are_written(tmp_path, monkeypatch, count, pixels):
    monkeypatch.setattr(tesseract, "_run_ocr", lambda *_: pytest.fail("OCR must not run"))
    image = Image.new("1", (pixels, 1))
    with pytest.raises(ValueError, match="size"):
        tesseract._ocr_batch([image] * count, tmp_path, 7, 4)
    assert not list(tmp_path.iterdir())
