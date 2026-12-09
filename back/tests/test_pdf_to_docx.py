"""Synthetic recognition, geometry, correction and real Word recovery checks."""

import copy
import io
import json

import pytest
from docx import Document
from PIL import Image, ImageDraw

from src.masking.docx_service import apply_docx_review_in_memory, review_docx_in_memory, unmask_docx_in_memory
from src.masking.mapping import parse_keys_yaml, placeholders_from_document
from src.masking.rule_based import RuleBasedMasker
from src.pdf_ocr.geometry import Word
from src.pdf_ocr.limits import PdfReviewError
from src.pdf_to_docx.layout import reconstruct
from src.pdf_to_docx.service import analyze, create_docx, sha


def bound_review(folder, blocks=None, state="ready"):
    (folder / "source.pdf").write_bytes(b"synthetic-source")
    page = {"page": 1, "raster_sha256": "a" * 64, "status": state, "blocks": blocks or []}
    review: dict = {"analysis_id": "bound", "source_sha256": sha(folder / "source.pdf"), "pages": [page]}
    (folder / "review.json").write_text(json.dumps(review))
    request = copy.deepcopy(review)
    request["pages"][0]["checked"] = True
    return request


def texts(data):
    doc = Document(io.BytesIO(data))
    return [p.text for p in doc.paragraphs], [[c.text for row in t.rows for c in row.cells] for t in doc.tables]


def test_correct_before_word_then_independent_money_and_actual_recovery(tmp_path):
    request = bound_review(
        tmp_path,
        [
            {
                "kind": "paragraph",
                "text": "Цена 1 25О руб.; повтор 1 250 руб.; НДС 20% — 250 руб.; одна тысяча рублей.",
            },
            {"kind": "table", "rows": [["Количество", "Цена, руб."], ["2", "1250"]]},
        ],
    )
    request["pages"][0]["blocks"][0]["text"] = request["pages"][0]["blocks"][0]["text"].replace("25О", "250")
    source_hash = sha(tmp_path / "source.pdf")
    recognized = create_docx(tmp_path, request)
    proposals, _ = review_docx_in_memory(recognized, RuleBasedMasker.for_labels(["amount"]), include_amounts=True)
    assert len(proposals) == 5
    assert len({p["id"] for p in proposals}) == 5
    assert not any(p["text"] in ("20", "20%", "2") for p in proposals)
    assert proposals[-1]["money_role"] == "unit_price"
    # Equal occurrences are deliberately decided independently.
    decisions = [{**p, "accepted": i != 1, "review_kind": "automatic"} for i, p in enumerate(proposals)]
    masked, _, keys, _ = apply_docx_review_in_memory(recognized, decisions)
    assert "повтор 1 250 руб." in texts(masked)[0][0]
    assert "[AMOUNT_" in texts(masked)[0][0]
    yaml = keys.to_yaml()
    restored, unused, _ = unmask_docx_in_memory(
        masked, placeholders_from_document(parse_keys_yaml(yaml)), keys_yaml=yaml
    )
    assert texts(restored) == texts(recognized)
    assert not unused
    assert sha(tmp_path / "source.pdf") == source_hash


@pytest.mark.parametrize("mutation", ["source", "analysis", "page", "raster", "unchecked", "missing", "order"])
def test_reject_stale_or_unchecked_pages(tmp_path, mutation):
    request = bound_review(tmp_path, state="error")
    if mutation == "source":
        (tmp_path / "source.pdf").write_bytes(b"changed")
    elif mutation == "analysis":
        request["analysis_id"] = "other"
    elif mutation == "page":
        request["pages"][0]["page"] = 2
    elif mutation == "raster":
        request["pages"][0]["raster_sha256"] = "other"
    elif mutation == "unchecked":
        request["pages"][0]["checked"] = False
    elif mutation == "missing":
        request["pages"] = []
    else:
        request["pages"] *= 2
    with pytest.raises(PdfReviewError):
        create_docx(tmp_path, request)


def test_complete_ruled_grid_and_ambiguous_fallback():
    image = Image.new("RGB", (1000, 1000), "white")
    draw = ImageDraw.Draw(image)
    for x in (100, 500, 900):
        draw.line((x, 200, x, 800), fill="black", width=3)
    for y in (200, 500, 800):
        draw.line((100, y, 900, y), fill="black", width=3)
    words = [
        Word("Количество", 120, 230, 150, 25),
        Word("Цена, руб.", 520, 230, 150, 25),
        Word("2", 120, 530, 20, 25),
        Word("1250", 520, 530, 60, 25),
    ]
    blocks, warnings = reconstruct(words, image)
    assert not warnings
    assert blocks == [
        {"kind": "table", "source_box": [100, 200, 900, 800], "rows": [["Количество", "Цена, руб."], ["2", "1250"]]}
    ]
    draw.rectangle((495, 400, 505, 600), fill="white")
    blocks, warnings = reconstruct(words, image)
    assert warnings
    assert all(block["kind"] == "paragraph" for block in blocks)
    assert "1250" in " ".join(block["text"] for block in blocks)


def test_short_estimate_table_keeps_columns_and_merged_heading():
    image = Image.new("RGB", (1000, 1400), "white")
    draw = ImageDraw.Draw(image)
    for x in (100, 400, 900):
        draw.line((x, 900, x, 1200), fill="black", width=3)
    draw.line((650, 1000, 650, 1200), fill="black", width=3)
    for y in (900, 1100, 1200):
        draw.line((100, y, 900, y), fill="black", width=3)
    draw.line((400, 1000, 900, 1000), fill="black", width=3)
    words = [
        Word("Наименование", 120, 950, 200, 25),
        Word("Стоимость, руб.", 470, 930, 300, 25),
        Word("Цена", 430, 1030, 100, 25),
        Word("Итого", 690, 1030, 100, 25),
        Word("Позиция А", 120, 1130, 180, 25),
        Word("1250", 430, 1130, 80, 25),
        Word("2500", 690, 1130, 80, 25),
    ]
    blocks, _ = reconstruct(words, image)
    assert len(blocks) == 1
    assert blocks[0]["kind"] == "table"
    assert blocks[0]["rows"] == [
        ["Наименование", "Стоимость, руб.", ""],
        ["", "Цена", "Итого"],
        ["Позиция А", "1250", "2500"],
    ]
    assert sorted(blocks[0]["merges"]) == [[0, 0, 1, 0], [0, 1, 0, 2]]


def test_failed_ocr_remains_visible_and_requires_acknowledgement(tmp_path, monkeypatch):
    from src.pdf_to_docx import service

    image = Image.new("RGB", (400, 400), "white")
    ImageDraw.Draw(image).rectangle((50, 50, 350, 350), fill="black")
    image.save(tmp_path / "source.pdf", resolution=200)
    monkeypatch.setattr(service, "prepare", lambda img: (img, [], {}))
    monkeypatch.setattr(service, "recognize", lambda *_: [])
    (tmp_path / "options.json").write_text(
        json.dumps({"pipeline_version": service.VERSION, "runtime_digest": service.digest()})
    )
    analyze(tmp_path)
    review = json.loads((tmp_path / "review.json").read_bytes())
    assert review["pages"][0]["status"] == "error"
    assert (tmp_path / "page-0001.png").exists()
    with pytest.raises(PdfReviewError):
        create_docx(tmp_path, review)
    review["pages"][0].update(checked=True, blocks=[{"kind": "paragraph", "text": "Исправлено оператором"}])
    assert texts(create_docx(tmp_path, review))[0] == ["Исправлено оператором"]


@pytest.mark.parametrize(
    "blocks",
    [[{"kind": "other"}], [{"kind": "table", "rows": []}], [{"kind": "table", "rows": [["x"], ["x", "y"]]}], None],
)
def test_invalid_corrected_structure(tmp_path, blocks):
    request = bound_review(tmp_path)
    request["pages"][0]["blocks"] = blocks
    with pytest.raises(PdfReviewError):
        create_docx(tmp_path, request)


@pytest.mark.parametrize(
    ("exit_code", "failure"), [(0, None), (1, "pdf_time_limit"), (1, "private contents"), (1, None)]
)
def test_native_runner_classified_failure_and_group_cleanup(tmp_path, monkeypatch, exit_code, failure):
    from src.pdf_to_docx import runner

    class Process:
        pid = 123456789
        returncode = exit_code

        def poll(self) -> int:
            return self.returncode

        def wait(self) -> int:
            return self.returncode

    monkeypatch.setattr(runner.subprocess, "Popen", lambda *_a, **_k: Process())
    killed = []
    monkeypatch.setattr(runner.os, "killpg", lambda *args: killed.append(args))
    if failure:
        (tmp_path / "failure").write_text(failure)
    if exit_code:
        with pytest.raises(PdfReviewError) as caught:
            runner.run("analyze", tmp_path)
        assert caught.value.code == (failure if failure and failure.startswith("pdf_") else "pdf_processing_failed")
    else:
        runner.run("analyze", tmp_path)
    assert killed


@pytest.mark.parametrize("action", ["analyze", "export", "invalid"])
def test_child_dispatch_safe_exit(tmp_path, monkeypatch, action):
    from src.pdf_to_docx import runner, service

    monkeypatch.setattr(runner.sys, "argv", ["runner", action, str(tmp_path), str(tmp_path)])
    monkeypatch.setattr(runner.signal, "alarm", lambda *_: None)
    monkeypatch.setattr(runner.os, "umask", lambda *_: None)
    monkeypatch.setattr(service, "analyze", lambda *_: None)
    monkeypatch.setattr(service, "create_docx", lambda *_: b"docx")
    (tmp_path / "request.json").write_text("{}")
    if action == "invalid":
        with pytest.raises(SystemExit):
            runner._main()
        assert (tmp_path / "failure").read_text() == "pdf_invalid_action"
    else:
        runner._main()


@pytest.mark.parametrize("limit", ["time", "memory", "progress"])
def test_native_tree_limits_and_progress(tmp_path, monkeypatch, limit):
    from src.pdf_to_docx import runner

    class Process:
        pid = 123456789
        returncode = 0
        checks = 0

        def poll(self) -> int | None:
            self.checks += 1
            return None if self.checks == 1 else 0

        def wait(self) -> int:
            return 0

    class Tree:
        def children(self, recursive) -> list:
            return []

        def is_running(self) -> bool:
            return True

        def memory_info(self) -> object:
            from types import SimpleNamespace

            return SimpleNamespace(rss=runner.MAX_RSS_BYTES + 1 if limit == "memory" else 100)

    times = iter([0, runner.MAX_JOB_SECONDS + 1 if limit == "time" else 0])
    monkeypatch.setattr(runner.time, "monotonic", lambda: next(times))
    monkeypatch.setattr(runner.time, "sleep", lambda *_: None)
    monkeypatch.setattr(runner.subprocess, "Popen", lambda *_a, **_k: Process())
    monkeypatch.setattr(runner.psutil, "Process", lambda *_: Tree())
    killed = []
    monkeypatch.setattr(runner.os, "killpg", lambda *args: killed.append(args))
    if limit == "progress":
        (tmp_path / "progress").write_text("80")
        progress = []
        checkpoints = []
        runner.run("analyze", tmp_path, progress=progress.append, checkpoint=lambda: checkpoints.append(True))
        assert progress == [80]
        assert checkpoints
    else:
        with pytest.raises(PdfReviewError) as caught:
            runner.run("analyze", tmp_path)
        assert caught.value.code == f"pdf_{limit}_limit"
    assert killed


def test_native_lock_shared_with_raster_pdf(tmp_path):
    import fcntl

    from src.pdf_to_docx.runner import run

    with (tmp_path.parent / ".pdf-processing.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with pytest.raises(PdfReviewError, match="pdf_busy"):
            run("analyze", tmp_path)


def test_recognition_refuses_changed_runtime_before_pdf_render(tmp_path):
    (tmp_path / "source.pdf").write_bytes(b"%PDF-synthetic")
    (tmp_path / "options.json").write_text(json.dumps({"pipeline_version": "old", "runtime_digest": "old"}))
    with pytest.raises(PdfReviewError, match="pdf_runtime_changed"):
        analyze(tmp_path)
