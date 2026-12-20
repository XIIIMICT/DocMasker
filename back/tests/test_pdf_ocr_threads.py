"""Bound native OCR parallelism without changing text, geometry or deadlines."""

from types import SimpleNamespace

import pytest
from PIL import Image

from src.pdf_ocr import raster, tesseract


@pytest.mark.parametrize("probe", ["words", "orientation", "osd"])
def test_all_tesseract_calls_override_inherited_thread_count(tmp_path, monkeypatch, probe):
    monkeypatch.setenv("OMP_THREAD_LIMIT", "8")
    monkeypatch.setenv("SYNTHETIC_KEEP", "kept")
    calls = []

    def run(_args, **kwargs: object) -> SimpleNamespace:
        calls.append(kwargs)
        return SimpleNamespace(stdout=b"level\ttext\tconf\n5\tWord\t90\n", returncode=0)

    monkeypatch.setattr(tesseract.subprocess, "run", run)
    image = Image.new("RGB", (40, 40), "white")
    if probe == "words":
        monkeypatch.setattr(tesseract.csv, "DictReader", lambda *_a, **_kw: [])
        assert tesseract._ocr(image, tmp_path / "probe.png", 3, 4) == []
        assert calls[0]["timeout"] == 4
    elif probe == "orientation":
        assert raster._orientation_score(image, tmp_path / "probe.png") == 0
    else:
        monkeypatch.setattr(raster, "_orientation_score", lambda *_: 0)
        raster.prepare(image)
    assert len(calls) == 1
    env = calls[0]["env"]
    assert isinstance(env, dict)
    assert env["OMP_THREAD_LIMIT"] == "1"
    assert "SYNTHETIC_KEEP" not in env  # Native tools cannot inherit arbitrary service variables.
