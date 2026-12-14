"""Single-use transport selection and bounded exchange with synthetic fixtures."""

from types import SimpleNamespace

import pytest

from src.office import isolated as office
from src.pdf_ocr import isolated, strict
from src.pdf_ocr.limits import PdfReviewError


@pytest.mark.parametrize("action", ["analyze", "export", "apply_pdf"])
def test_strict_no_fallback(tmp_path, monkeypatch, action):
    monkeypatch.setattr(
        office,
        "get_settings",
        lambda: SimpleNamespace(
            office_runner_socket="/normal/runner.sock", strict_runner_socket="/strict/once.sock", strict_pdf_socket=None
        ),
    )
    monkeypatch.setattr(isolated.subprocess, "Popen", lambda *_args, **_kwargs: pytest.fail("fallback"))
    (tmp_path / ("options.json" if action == "analyze" else "request.json")).write_text('{"strict":true}')
    with pytest.raises(PdfReviewError, match="pdf_strict_unavailable"):
        isolated.run(action, tmp_path)


def test_pdf_transfer_excludes_unexpected_files(tmp_path):
    output = tmp_path / "output"
    output.mkdir()
    with pytest.raises(ValueError, match=r"^$"):
        strict.transfer(tmp_path, output, "analyze", outbound=True)
    for name in ("page-0001.png", "review.json", "input", "request.json", "page-0001.png.bak"):
        (tmp_path / name).write_bytes(b"synthetic")
    strict.transfer(tmp_path, output, "analyze", outbound=True)
    assert {p.name for p in output.iterdir()} == {"page-0001.png", "review.json"}


def test_pdf_transfer_rejects_symlink(tmp_path):
    output = tmp_path / "output"
    output.mkdir()
    (tmp_path / "input").write_bytes(b"synthetic")
    (tmp_path / "masked.pdf").symlink_to(tmp_path / "input")
    with pytest.raises(OSError, match=r".+"):
        strict.transfer(tmp_path, output, "export", outbound=True)
    assert not list(output.iterdir())


def test_pdf_restore_uses_configured_sandbox_without_decoding_keys(tmp_path, monkeypatch):
    monkeypatch.setattr(isolated, "get_settings", lambda: SimpleNamespace(strict_pdf_socket="/pdf/once.sock"))
    monkeypatch.setattr(isolated.subprocess, "Popen", lambda *_args, **_kwargs: pytest.fail("fallback"))
    calls = []
    monkeypatch.setattr(strict, "process", lambda *args: calls.append(args[0]))
    (tmp_path / "request.json").write_bytes(b"archive")
    isolated.run("restore_pdf", tmp_path)
    assert calls == ["restore_pdf"]
