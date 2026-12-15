"""One-shot protocol refusals and format routing using synthetic fixtures only."""

import io
import json
import zipfile

import pytest
from docx import Document
from lxml import etree  # ty: ignore[missing-module-member]
from test_office_docx import supported_docx
from test_office_xlsx import workbook_bytes, xlsm

from src.office import engine_worker
from src.office.recovery import restore_original, seal_pair

_CUSTOM_XML_MARKER = b"synthetic-private-xml-value"
_WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_DOC_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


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


def _docx_with_custom_xml(dependency: str = "unbound") -> bytes:
    document = Document()
    document.add_paragraph().add_run("Иван Петров").bold = True
    document.add_table(rows=1, cols=2, style="Table Grid").rows[0].cells[0].text = "Учебная ячейка"
    document.sections[0].header.paragraphs[0].text = "Учебный колонтитул"
    original = io.BytesIO()
    document.save(original)
    result = io.BytesIO()
    with zipfile.ZipFile(original) as source, zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED) as target:
        relationships = etree.fromstring(source.read("word/_rels/document.xml.rels"))
        relation = next(item for item in relationships if item.get("Type", "").endswith("/customXml"))
        if dependency == "non_custom_relationship":
            relation.set("Type", f"{_DOC_REL_NS}/styles")
        for name in source.namelist():
            data = source.read(name)
            if name == "customXml/item1.xml":
                data = (
                    b'<sample><note private="' + _CUSTOM_XML_MARKER + b'">' + _CUSTOM_XML_MARKER + b"</note></sample>"
                )
            elif name == "word/_rels/document.xml.rels":
                data = etree.tostring(relationships)
            elif name == "word/document.xml" and dependency in {"data_binding", "relationship_id"}:
                root = etree.fromstring(data)
                body = root.find(f"{{{_WORD_NS}}}body")
                control = etree.Element(f"{{{_WORD_NS}}}sdt")
                body.insert(0, control)
                properties = etree.SubElement(control, f"{{{_WORD_NS}}}sdtPr")
                if dependency == "data_binding":
                    binding = etree.SubElement(properties, f"{{{_WORD_NS}}}dataBinding")
                    binding.set(f"{{{_WORD_NS}}}xpath", "/sample/note")
                else:
                    control.set(f"{{{_DOC_REL_NS}}}id", relation.get("Id"))
                etree.SubElement(control, f"{{{_WORD_NS}}}sdtContent")
                data = etree.tostring(root)
            target.writestr(name, data)
    return result.getvalue()


def test_native_docx_strips_unbound_custom_xml_and_preserves_formatting(tmp_path, monkeypatch):
    original = _docx_with_custom_xml()
    request: dict = {"kind": "docx", "action": "review", "selected_types": ["person"]}
    assert action(tmp_path, monkeypatch, original, request) == {"ok": True}
    review_bytes = (tmp_path / "review.json").read_bytes()
    proposals = json.loads(review_bytes)["proposals"]
    assert [item["text"] for item in proposals] == ["Иван Петров"]
    assert _CUSTOM_XML_MARKER not in review_bytes
    normalized = (tmp_path / "source.docx").read_bytes()
    request |= {"action": "confirm", "decisions": [dict(item, accepted=True) for item in proposals]}
    assert action(tmp_path, monkeypatch, normalized, request) == {"ok": True}
    masked = (tmp_path / "masked.docx").read_bytes()
    for artifact in (normalized, masked):
        with zipfile.ZipFile(io.BytesIO(artifact)) as archive:
            assert not any(name.startswith("customXml/") for name in archive.namelist())
            assert not any(_CUSTOM_XML_MARKER in archive.read(name) for name in archive.namelist())
            assert b"customXml" not in archive.read("word/_rels/document.xml.rels")
            assert b"customXml" not in archive.read("[Content_Types].xml")
    result = Document(io.BytesIO(masked))
    assert result.paragraphs[0].text == "[PERSON_1]"
    assert result.paragraphs[0].runs[0].bold is True
    style = result.tables[0].style
    assert style is not None
    assert style.name == "Table Grid"
    assert result.tables[0].cell(0, 0).text == "Учебная ячейка"
    assert result.sections[0].header.paragraphs[0].text == "Учебный колонтитул"
    assert restore_original(masked, seal_pair(original, masked, "docx")) == (original, "docx")


@pytest.mark.parametrize("dependency", ["data_binding", "relationship_id", "non_custom_relationship"])
def test_native_docx_refuses_custom_xml_dependencies_before_preview(tmp_path, monkeypatch, dependency):
    request = {"kind": "docx", "action": "review", "selected_types": ["person"]}
    assert action(tmp_path, monkeypatch, _docx_with_custom_xml(dependency), request) == {
        "ok": False,
        "code": "docx_custom_xml",
    }
    assert not (tmp_path / "source.docx").exists()
    assert not (tmp_path / "review.json").exists()
    assert not (tmp_path / "masked.docx").exists()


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
