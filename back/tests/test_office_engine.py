"""One-shot protocol refusals and format routing using synthetic fixtures only."""

import json

import pytest
from test_office_docx import supported_docx
from test_office_xlsx import workbook_bytes, xlsm

from src.office import engine_worker


@pytest.fixture(autouse=True)
def retain_test_interpreter(monkeypatch):
    # Real RTF conversion uses a separate Linux process. Protocol-only tests
    # must observe its response without exiting the pytest interpreter.
    monkeypatch.setattr(engine_worker.os, "_exit", lambda _code: None)


def action(tmp_path, monkeypatch, source, request):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "input").write_bytes(source)
    (tmp_path / "request.json").write_text(json.dumps(request))
    engine_worker.main()
    return json.loads((tmp_path / "response.json").read_bytes())


@pytest.mark.parametrize(
    "envelope", [[], None, {"kind": "executable", "action": "review"}, {"kind": "docx", "action": "other"}, {}]
)
def test_invalid_protocol_never_publishes_output(tmp_path, monkeypatch, envelope):
    response = action(tmp_path, monkeypatch, b"synthetic", envelope)
    assert response == {"ok": False, "code": "invalid_document"}
    assert not (tmp_path / "masked.docx").exists()


@pytest.mark.parametrize("kind", ["docx", "xlsx", "xlsm"])
def test_review_and_confirmation_use_same_normalized_copy(tmp_path, monkeypatch, kind):
    source = supported_docx() if kind == "docx" else workbook_bytes()
    if kind == "xlsm":
        source = xlsm(source)
    request: dict = {"kind": "docx", "action": "review", "selected_types": ["person"], "xlsm_enabled": True}
    assert action(tmp_path, monkeypatch, source, request) == {"ok": True}
    review = json.loads((tmp_path / "review.json").read_bytes())
    assert review["kind"] == kind
    normalized = (tmp_path / "source.docx").read_bytes()
    request |= {
        "kind": kind,
        "action": "confirm",
        "decisions": [dict(item, accepted=True) for item in review["proposals"]],
    }
    assert action(tmp_path, monkeypatch, normalized, request) == {"ok": True}
    assert (tmp_path / "masked.docx").is_file()
    assert (tmp_path / "mapping.yaml").is_file()
    assert (tmp_path / "source.docx").read_bytes() == normalized


def test_macro_import_flag_is_server_required(tmp_path, monkeypatch):
    response = action(
        tmp_path,
        monkeypatch,
        xlsm(workbook_bytes()),
        {"kind": "docx", "action": "review", "selected_types": ["person"]},
    )
    assert response == {"ok": False, "code": "xlsm_disabled"}


def test_formula_input_refusal_reports_coordinates_only(tmp_path, monkeypatch):
    request: dict = {"kind": "xlsx", "action": "review", "selected_types": ["amount"]}
    source = workbook_bytes()
    assert action(tmp_path, monkeypatch, source, request)["ok"]
    review = json.loads((tmp_path / "review.json").read_bytes())
    request |= {"action": "confirm", "decisions": [dict(item, accepted=True) for item in review["proposals"]]}
    response = action(tmp_path, monkeypatch, source, request)
    assert response == {"ok": False, "code": "formula_target", "locations": [{"sheet_index": 1, "cell": "B2"}]}
    assert not (tmp_path / "masked.docx").exists()


def test_bad_rtf_refused_before_converter(tmp_path, monkeypatch):
    response = action(
        tmp_path,
        monkeypatch,
        rb"{\rtf1 {\field INCLUDEPICTURE}}",
        {"kind": "rtf", "action": "review", "selected_types": ["person"]},
    )
    assert response == {"ok": False, "code": "rtf_active_content"}
