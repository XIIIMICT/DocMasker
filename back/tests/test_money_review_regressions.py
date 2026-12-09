"""Synthetic DOCX money acceptance regressions; no external documents or services."""

import io
import json
import zipfile

import pytest
from docx import Document
from httpx2 import ASGITransport, AsyncClient

from src.main import app
from src.masking.docx_service import apply_docx_review_in_memory, review_docx_in_memory, unmask_docx_in_memory
from src.masking.mapping import parse_keys_yaml, placeholders_from_document
from src.masking.money import MoneyCandidate, detect_money
from src.masking.rule_based import RuleBasedMasker

etree = __import__("lxml.etree", fromlist=["etree"])

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def document(text: str = "", *, headers: list[str] | None = None, values: list[str] | None = None) -> bytes:
    doc = Document()
    if text:
        doc.add_paragraph(text)
    if headers:
        table = doc.add_table(rows=2, cols=len(headers))
        for index, value in enumerate(headers):
            table.cell(0, index).text = value
        for index, value in enumerate(values or []):
            table.cell(1, index).text = value
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


def xml_text(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        root = etree.fromstring(archive.read("word/document.xml"))
    return "".join(root.itertext())


def review(data: bytes):
    return review_docx_in_memory(data, RuleBasedMasker.for_labels(["amount"]), include_amounts=True)[0]


@pytest.mark.parametrize("heading", ["Цена, руб.", "Стоимость", "Стоимость, ₽", "НДС, руб."])
def test_single_monetary_column(heading: str) -> None:
    proposals = review(document(headers=["Артикул", heading], values=["1250", "1 250"]))
    assert [item["text"] for item in proposals] == ["1 250"]
    assert proposals[0]["money_currency"] == (None if heading == "Стоимость" else "RUB")


def test_column_roles_use_only_current_heading() -> None:
    proposals = review(
        document(
            headers=["Количество", "Цена, руб.", "НДС, %", "НДС, руб.", "Итого, руб."],
            values=["2", "1 000", "20", "400", "2 400"],
        )
    )
    assert [item["text"] for item in proposals] == ["1 000", "400", "2 400"]
    assert [item["money_role"] for item in proposals] == ["unit_price", "vat_amount", "total"]
    assert all(item["money_warning"] for item in proposals)


@pytest.mark.parametrize("date", ["12.05.2026", "2026-05-12"])
def test_protect_full_date_ranges(date: str) -> None:
    text = f"Сумма по акту от {date} — 1 250,00 руб."
    assert [text[item.start : item.end] for item in detect_money(text)] == ["1 250,00 руб."]
    assert [item.canonical for item in detect_money("Цена 12.05 руб.")] == ["12.05"]


@pytest.mark.parametrize(
    ("sign", "kopeks", "canonical"), [("−", "75", "-1250.75"), ("-", "50", "-1250.50"), ("", "00", "1250.00")]
)
def test_rubles_kopeks_sign_and_exact_slices(sign: str, kopeks: str, canonical: str) -> None:
    text = f"{sign}1 250 руб. {kopeks} коп."
    items = detect_money(text)
    assert len(items) == 1
    assert items[0].canonical == canonical
    assert len(items[0].mask_ranges) == 2
    assert text[items[0].start : items[0].end] == text


@pytest.mark.parametrize("text", ["пять, 17 руб.", "пять 17 руб.", "пять. 17 руб."])
def test_words_cannot_jump_over_other_content(text: str) -> None:
    assert [text[item.start : item.end] for item in detect_money(text)] == ["17 руб."]


def test_pair_requires_different_kinds_and_equal_value() -> None:
    assert len(detect_money("1 250 руб. 1250 руб.")) == 2
    items = detect_money("1 250 руб. (одна тысяча двести пятьдесят рублей)")
    assert len(items) == 1
    assert len(items[0].mask_ranges) == 2
    mismatch = detect_money("1 250 руб. (одна тысяча рублей)")
    assert len(mismatch) == 2
    assert all(item.warning for item in mismatch)


def test_explicit_currency_conflict_is_visible() -> None:
    items = review(document(headers=["Артикул", "Цена, руб."], values=["17", "$1250"]))
    assert items[0]["money_currency"] == "USD"
    assert "валют" in items[0]["money_warning"].lower()


def test_only_selected_occurrence_and_roundtrip() -> None:
    text = "📎 Цена 1 250 руб.; акция 1 250 руб."
    data = document(text)
    proposals = review(data)
    result, _, keys, _ = apply_docx_review_in_memory(
        data, [{**proposals[1], "accepted": True, "review_kind": "automatic"}]
    )
    assert xml_text(result) == "📎 Цена 1 250 руб.; акция [AMOUNT_1] руб."
    restored, unused, _ = unmask_docx_in_memory(
        result, placeholders_from_document(parse_keys_yaml(keys.to_yaml())), keys_yaml=keys.to_yaml()
    )
    assert xml_text(restored) == text
    assert not unused


@pytest.mark.parametrize("tamper", ["missing_part", "missing_ranges", "short_ranges", "wrong_text", "overlap"])
async def test_direct_request_rejects_entire_invalid_plan(tamper: str) -> None:
    data = document("Итого 1 250 руб. 00 коп.")
    proposal = review(data)[0]
    decisions = [{**proposal, "accepted": True, "review_kind": "automatic"}]
    if tamper == "missing_part":
        decisions[0]["part"] = "word/missing.xml"
    elif tamper == "missing_ranges":
        decisions[0]["mask_ranges"] = []
    elif tamper == "short_ranges":
        decisions[0]["mask_ranges"] = proposal["mask_ranges"][:1]
    elif tamper == "wrong_text":
        decisions[0]["text"] = "wrong"
    else:
        decisions.append({**proposal, "id": "another", "accepted": True, "review_kind": "manual", "mask_ranges": []})
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/apply-review",
            files={"file": ("synthetic.docx", data)},
            data={"decisions": json.dumps(decisions, ensure_ascii=False)},
        )
    assert response.status_code == 422
    assert "application/json" in response.headers["content-type"]


def test_manual_range_need_not_be_detected_and_rejects_combining_split() -> None:
    data = document("е\u0308 тестовое значение")
    plan: dict[str, object] = {
        "id": "manual",
        "part": "word/document.xml",
        "container_index": 0,
        "label": "amount",
        "text": "е",
        "start": 0,
        "end": 1,
        "accepted": True,
        "review_kind": "manual",
    }
    with pytest.raises(ValueError, match="символ"):
        apply_docx_review_in_memory(data, [plan])
    plan.update(text="тестовое", start=3, end=11)
    result, _, _, _ = apply_docx_review_in_memory(data, [plan])
    assert xml_text(result) == "е\u0308 [AMOUNT_1] значение"


def test_merged_table_does_not_inherit_heading() -> None:
    doc = Document(io.BytesIO(document(headers=["Артикул", "Цена, руб."], values=["17", "1 250"])))
    doc.tables[0].cell(0, 0).merge(doc.tables[0].cell(0, 1))
    out = io.BytesIO()
    doc.save(out)
    assert not review(out.getvalue())


def test_textbox_and_deleted_revision_are_not_conflated() -> None:
    data = document("Цена 1 250 руб.")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    root = etree.fromstring(entries["word/document.xml"])
    body = root.find(f"{{{W}}}body")
    paragraph = body.find(f"{{{W}}}p")
    deleted = etree.SubElement(paragraph, f"{{{W}}}del")
    run = etree.SubElement(deleted, f"{{{W}}}r")
    etree.SubElement(run, f"{{{W}}}delText").text = "1 250 руб."
    outer = etree.SubElement(body, f"{{{W}}}p")
    run = etree.SubElement(outer, f"{{{W}}}r")
    content = etree.SubElement(run, f"{{{W}}}txbxContent")
    inner = etree.SubElement(content, f"{{{W}}}p")
    run = etree.SubElement(inner, f"{{{W}}}r")
    etree.SubElement(run, f"{{{W}}}t").text = "Цена 2 500 руб."
    entries["word/document.xml"] = etree.tostring(root)
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        for name, value in entries.items():
            archive.writestr(name, value)
    proposals = review(out.getvalue())
    assert [item["text"] for item in proposals] == ["1 250 руб.", "2 500 руб."]
    result, _, _, _ = apply_docx_review_in_memory(
        out.getvalue(), [{**item, "accepted": True, "review_kind": "automatic"} for item in proposals]
    )
    assert "1 250" not in xml_text(result)
    assert "2 500" not in xml_text(result)
    with zipfile.ZipFile(io.BytesIO(result)) as archive:
        assert b"delText" not in archive.read("word/document.xml")


def test_post_export_check_proves_selected_location(monkeypatch) -> None:
    from src.masking.ooxml import package

    data = document("Цена 1 250 руб.; акция 1 250 руб.")
    item = review(data)[1]
    actual = package._rewrite_container

    def corrupt_rewrite(container, spans) -> None:
        # Simulate the old bug: replace the first copy instead of the selected second.
        start = container.text().index("1 250")
        actual(container, [(start, start + 5, spans[0][2])])

    monkeypatch.setattr(package, "_rewrite_container", corrupt_rewrite)
    with pytest.raises(ValueError, match="выбранного вхождения"):
        apply_docx_review_in_memory(data, [{**item, "accepted": True, "review_kind": "automatic"}])


def test_currency_date_vat_and_contract_regressions() -> None:
    text = "Итого 1 200 руб., в том числе НДС 20% — 200 руб.; договор № 1250"
    items = detect_money(text)
    assert [text[item.start : item.end] for item in items] == ["1 200 руб.", "200 руб."]
    assert [item.role for item in items] == ["total", "vat_amount"]
    assert all(item.warning for item in items)
    assert detect_money("Цена 1,250 руб.")[0].canonical is None


@pytest.mark.parametrize(
    "part", ["word/header1.xml", "word/footer1.xml", "word/footnotes.xml", "word/endnotes.xml", "customXml/item1.xml"]
)
def test_supported_parts_and_custom_xml_have_explicit_coverage(part: str) -> None:
    data = document("Основной текст")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    tag = "p"
    entries[part] = f'<w:{tag} xmlns:w="{W}"><w:r><w:t>Цена 1 250 руб.</w:t></w:r></w:{tag}>'.encode()
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        for name, value in entries.items():
            archive.writestr(name, value)
    proposals, _ = review_docx_in_memory(out.getvalue(), RuleBasedMasker.for_labels(["amount"]), include_amounts=True)
    target = next(item for item in proposals if item["part"] == part)
    result, _, _, _ = apply_docx_review_in_memory(
        out.getvalue(), [{**target, "review_kind": "automatic", "accepted": True}]
    )
    with zipfile.ZipFile(io.BytesIO(result)) as archive:
        assert "1 250" not in "".join(etree.fromstring(archive.read(part)).itertext())


def test_arbitrary_custom_xml_is_not_claimed_as_scanned() -> None:
    data = document("Основной текст")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    entries["customXml/item1.xml"] = "<private><amount>1 250 руб.</amount></private>".encode()
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        for name, value in entries.items():
            archive.writestr(name, value)
    proposals, _ = review_docx_in_memory(out.getvalue(), RuleBasedMasker.for_labels(["amount"]), include_amounts=True)
    assert not proposals
    result, _, _, coverage = apply_docx_review_in_memory(out.getvalue(), [])
    assert "custom_xml" in coverage.unprocessed_text_parts
    with zipfile.ZipFile(io.BytesIO(result)) as archive:
        assert archive.read("customXml/item1.xml") == entries["customXml/item1.xml"]


def test_automatic_money_is_recomputed_once_per_container(monkeypatch) -> None:
    from src.masking.ooxml import package

    data = document("Цена 1 250 руб.; цена 2 500 руб.; цена 3 750 руб.")
    proposals = review(data)
    calls = 0
    original = package.detect_money

    def counted(text: str, **kwargs: str) -> list[MoneyCandidate]:
        nonlocal calls
        calls += 1
        return original(text, **kwargs)

    monkeypatch.setattr(package, "detect_money", counted)
    result, _, _, _ = apply_docx_review_in_memory(
        data, [{**item, "review_kind": "automatic", "accepted": True} for item in proposals]
    )
    assert calls == 1
    assert xml_text(result) == "Цена [AMOUNT_1] руб.; цена [AMOUNT_2] руб.; цена [AMOUNT_3] руб."


async def test_valid_then_invalid_request_returns_no_partial_document() -> None:
    data = document("Цена 1 250 руб.; цена 2 500 руб.")
    proposals = review(data)
    decisions = [{**item, "accepted": True, "review_kind": "automatic"} for item in proposals]
    decisions[1]["text"] = "неверная подстрока"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/apply-review",
            files={"file": ("synthetic.docx", data)},
            data={"decisions": json.dumps(decisions, ensure_ascii=False)},
        )
    assert response.status_code == 422
    assert "application/json" in response.headers["content-type"]
    assert "Content-Disposition" not in response.headers


@pytest.mark.parametrize("invalid", ["bounds", "container", "label"])
async def test_manual_request_rejects_invalid_source_coordinates(invalid: str) -> None:
    data = document("Тестовое значение")
    decision = {
        "id": "manual",
        "part": "word/document.xml",
        "container_index": 0,
        "label": "amount",
        "text": "Тестовое",
        "start": 0,
        "end": 8,
        "accepted": True,
        "review_kind": "manual",
        "mask_ranges": [],
    }
    if invalid == "bounds":
        decision["end"] = 100
    elif invalid == "container":
        decision["container_index"] = 100
    else:
        decision["label"] = "unknown"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/apply-review",
            files={"file": ("synthetic.docx", data)},
            data={"decisions": json.dumps([decision], ensure_ascii=False)},
        )
    assert response.status_code == 422
    assert "application/json" in response.headers["content-type"]


def test_manual_money_metadata_is_recomputed_from_exact_locator() -> None:
    from src.masking.docx_service import locate_docx_review_selection

    data = document("Цена 1 250 руб.; акция 1250 руб.")
    item = review(data)[1]
    start = int(item["start"]) - len("акция ")
    selected = str(item["container_text"])[start : int(item["end"])]
    proposal = locate_docx_review_selection(
        data,
        container_text=str(item["container_text"]),
        text=selected,
        start=start,
        end=int(item["end"]),
        label="amount",
        part=str(item["part"]),
        container_index=int(item["container_index"]),
    )
    assert proposal["money_canonical"] == "1250"
    assert proposal["money_currency"] == "RUB"
    assert not proposal.get("mask_ranges")


@pytest.mark.parametrize(
    ("row_index", "offset_tag"), [(0, "gridBefore"), (0, "gridAfter"), (1, "gridBefore"), (1, "gridAfter")]
)
def test_shifted_table_rows_do_not_inherit_price_by_cell_index(row_index: int, offset_tag: str) -> None:
    doc = Document(io.BytesIO(document(headers=["Артикул", "Цена, руб."], values=["1250", "4"])))
    row = doc.tables[0].rows[row_index]._tr
    properties = row.get_or_add_trPr()
    offset = etree.SubElement(properties, f"{{{W}}}{offset_tag}")
    offset.set(f"{{{W}}}val", "1")
    out = io.BytesIO()
    doc.save(out)
    proposals = review(out.getvalue())
    assert not proposals  # Conservative inference: do not claim that quantity 4 is a price.


@pytest.mark.parametrize("cluster", ["🇱🇻", "👍🏽"])
@pytest.mark.parametrize("selection", ["left_half", "right_half", "whole"])
@pytest.mark.parametrize("split_runs", [False, True])
async def test_server_validates_full_paragraph_graphemes(cluster: str, selection: str, split_runs: bool) -> None:
    doc = Document()
    paragraph = doc.add_paragraph()
    paragraph.add_run("Тест ")
    if split_runs:
        paragraph.add_run(cluster[0]).bold = True
        paragraph.add_run(cluster[1]).italic = True
    else:
        paragraph.add_run(cluster)
    paragraph.add_run(" конец")
    source = io.BytesIO()
    doc.save(source)
    start = len("Тест ") + (1 if selection == "right_half" else 0)
    end = len("Тест ") + (1 if selection == "left_half" else 2)
    value = ("Тест " + cluster + " конец")[start:end]
    decision = {
        "id": "manual-grapheme",
        "part": "word/document.xml",
        "container_index": 0,
        "label": "amount",
        "text": value,
        "start": start,
        "end": end,
        "accepted": True,
        "review_kind": "manual",
        "mask_ranges": [],
    }
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/apply-review",
            files={"file": ("synthetic.docx", source.getvalue())},
            data={"decisions": json.dumps([decision], ensure_ascii=False)},
        )
    if selection != "whole":
        assert response.status_code == 422
        assert "application/json" in response.headers["content-type"]
        assert "Content-Disposition" not in response.headers
        assert "целый символ" in response.json()["detail"]
    else:
        assert response.status_code == 200
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            masked_name = next(name for name in archive.namelist() if name.endswith(".docx"))
            keys_name = next(name for name in archive.namelist() if name.endswith(".yaml"))
            masked = archive.read(masked_name)
            keys_yaml = archive.read(keys_name).decode()
            keys = parse_keys_yaml(keys_yaml)
        assert xml_text(masked) == "Тест [AMOUNT_1] конец"
        restored, unused, _ = unmask_docx_in_memory(masked, placeholders_from_document(keys), keys_yaml=keys_yaml)
        assert xml_text(restored) == "Тест " + cluster + " конец"
        assert not unused


def test_equal_cell_counts_with_different_logical_columns_do_not_mask_quantity() -> None:
    doc = Document(io.BytesIO(document(headers=["Артикул", "Цена, руб."], values=["1250", "4"])))
    table = doc.tables[0]
    etree.SubElement(table._tbl.tblGrid, f"{{{W}}}gridCol").set(f"{{{W}}}w", "1200")
    for row_index, offset_tag in [(0, "gridAfter"), (1, "gridBefore")]:
        offset = etree.SubElement(table.rows[row_index]._tr.get_or_add_trPr(), f"{{{W}}}{offset_tag}")
        offset.set(f"{{{W}}}val", "1")
    # Same two physical cells, but data columns start one logical position later.
    out = io.BytesIO()
    doc.save(out)
    assert not review(out.getvalue())
    table.rows[1]._tr.tc_lst[0].find(f".//{{{W}}}t").text = "1250 руб."
    out = io.BytesIO()
    doc.save(out)
    assert [item["text"] for item in review(out.getvalue())] == ["1250 руб."]
