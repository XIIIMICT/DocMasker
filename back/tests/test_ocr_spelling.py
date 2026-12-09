"""Synthetic offline suggestions, exact ranges, protected values and API bounds."""

from typing import Never

import pytest
from httpx2 import ASGITransport, AsyncClient

from src.main import app
from src.pdf_to_docx import spelling as service


@pytest.mark.parametrize(
    ("word", "expected"),
    [
        ("Колнчество", "Количество"),
        ("КОЛИЧЕСВТО", "КОЛИЧЕСТВО"),
        ("колнчство", "количество"),
        ("стоимосьт", "стоимость"),
        ("докумет", "документ"),
    ],
)
def test_synthetic_spelling_variants(word, expected):
    result = service.check_spelling(word)
    assert result["issues"][0]["word"] == word
    assert result["issues"][0]["suggestions"][0] == expected
    assert not result["limited"]


def test_code_points_repeats_and_no_dictionary_learning(monkeypatch):
    text = "📎👍🏽 Колнчество; Колнчество"
    terms = service._terms()
    result = service.check_spelling(text)
    assert len(result["issues"]) == 2
    assert result["issues"][0]["start"] == 4
    assert result["issues"][1]["start"] > result["issues"][0]["end"]
    for issue in result["issues"]:
        assert text[issue["start"] : issue["end"]] == issue["word"]
    assert service._terms() is terms


def test_valid_inflections_names_identifiers_and_network_addresses_are_untouched():
    text = "Количество проверяются Иванов Иван Иванович РОСХИМ ООО «Росхим» СНИЛС 112-233-445 95 ИНН 7700000000 12.05.2026 −1 250,75 ₽ test@example.test https://пример.рф/колнчество е\u0308"
    result = service.check_spelling(text)
    assert result["issues"] == []
    assert result["skipped_words"] > 0


def test_only_finite_obvious_rule_can_enter_batch():
    result = service.check_spelling("догов0р колнчество")
    assert result["issues"][0]["obvious"] is True
    assert result["issues"][0]["suggestions"] == ["договор"]
    assert result["issues"][1]["obvious"] is False
    for protected in [
        "1 25O руб.",
        "НДС 2O%",
        "№ А0-1250",
        "ФИО: Иван догов0р Иванович",
        "ООО «догов0р»",
        "КУЧУКСУЛЬФАТ",
        "ИНН 77O7083893",
        "Адрес: догов0р 12",
        "Догов0р",
        "ДОГОВ0Р",
    ]:
        assert service.check_spelling(protected)["issues"] == []


def test_protocol_failure_is_not_a_clean_report(monkeypatch):
    import subprocess

    monkeypatch.setattr(
        service.subprocess, "run", lambda *_a, **_kw: subprocess.CompletedProcess([], 0, b"header\nwrong\n", b"")
    )
    with pytest.raises(OSError, match="spelling_protocol"):
        service.check_spelling("колнчество")


def test_unknown_lowercase_word_without_a_guess_is_honest():
    result = service.check_spelling("жжжжжжжжжжжж")
    assert result["issues"][0]["suggestions"] == []


def test_limits_are_visible(monkeypatch):
    monkeypatch.setattr(service, "MAX_TOKENS", 2)
    assert service.check_spelling("стоимость цена количество")["limited"]
    monkeypatch.setattr(service, "MAX_ISSUES", 1)
    assert len(service.check_spelling("колнчество докумет")["issues"]) == 1
    monkeypatch.setattr(service, "MAX_UNKNOWN", 1)
    assert service.check_spelling("колнчество докумет")["limited"]
    assert service._distance("аб", "ба") == 1
    assert service._distance("", "аб") == 2


async def test_real_api_no_store_and_exact_words():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        result = await client.post("/api/pdf-to-docx/spelling", json={"text": "Колнчество"})
    assert result.status_code == 200
    assert result.headers["cache-control"] == "no-store"
    assert result.headers["x-request-id"]
    assert result.json()["issues"][0]["suggestions"][0] == "Количество"


async def test_page_obvious_batch_is_bounded_and_protects_cells_without_native_dictionary(monkeypatch):
    def fail(*_args: object, **_kwargs: object) -> Never:
        raise AssertionError

    monkeypatch.setattr(service.subprocess, "run", fail)
    texts = [
        "догов0р",
        "Колнчество",
        "1 25O руб.",
        "НДС 2O%",
        "№ А0-1250",
        "ФИО: Иван догов0р Иванович",
        "ООО «догов0р»",
    ]
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        result = await client.post("/api/pdf-to-docx/spelling", json={"texts": texts, "obvious_only": True})
        assert result.status_code == 200
        reports = result.json()["reports"]
        assert len(reports) == len(texts)
        assert reports[0]["issues"][0]["suggestions"] == ["договор"]
        assert all(not report["issues"] for report in reports[1:])
        assert result.headers["cache-control"] == "no-store"
        for payload in [
            {"texts": ["x"] * 65, "obvious_only": True},
            {"texts": ["x" * 4001] * 2, "obvious_only": True},
            {"texts": [], "obvious_only": True},
            {"texts": ["догов0р"], "obvious_only": False},
        ]:
            assert (await client.post("/api/pdf-to-docx/spelling", json=payload)).status_code == 422


@pytest.mark.parametrize("payload", [{"text": "x" * 8001}, {"text": 123}, {"text": "Синтетика", "unknown": True}, []])
async def test_api_rejects_bad_requests_without_echo(payload):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        result = await client.post("/api/pdf-to-docx/spelling", json=payload)
    assert result.status_code == 422
    assert set(result.json()) == {"code", "detail", "request_id"}
    assert "Синтетика" not in result.text


async def test_stream_limit_and_unavailable_dictionary(monkeypatch):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        result = await client.post("/api/pdf-to-docx/spelling", content=b"x" * (64 * 1024 + 1))
        assert result.status_code == 413

        def fail(_text) -> Never:
            msg = "synthetic private detail"
            raise OSError(msg)

        monkeypatch.setattr("src.pdf_to_docx.spelling_router.check_spelling", fail)
        result = await client.post("/api/pdf-to-docx/spelling", json={"text": "колнчество"})
    assert result.status_code == 503
    assert "synthetic private detail" not in result.text


@pytest.mark.parametrize("name", ["Н аименование", "Н аминование", "Наменование", "НАМИНОВАНИЕ", "H аименование"])
def test_complete_estimate_heading_has_exact_nonoverlapping_automatic_repairs(name):
    text = f"{name} работ 6 и затрат, единица измерения"
    report = service.check_spelling(text, obvious_only=True)
    assert report["issues"]
    result = text
    boundary = len(text)
    for issue in sorted(report["issues"], key=lambda x: -x["start"]):
        assert issue["obvious"]
        assert issue["end"] <= boundary
        assert text[issue["start"] : issue["end"]] == issue["word"]
        result = result[: issue["start"]] + issue["suggestions"][0] + result[issue["end"] :]
        boundary = issue["start"]
    expected = "НАИМЕНОВАНИЕ" if name.isupper() else "Наименование"
    assert result == f"{expected} работ и затрат, единица измерения"


def test_latin_h_heading_with_wrapped_units_uses_original_spans():
    text = "H аименование работ 6 и затрат, единица\nизмерения"
    report = service.check_spelling(text, obvious_only=True)
    assert [issue["word"] for issue in report["issues"]] == ["H аименование", "работ 6"]
    assert [issue["suggestions"] for issue in report["issues"]] == [["Наименование"], ["работ"]]
    for issue in report["issues"]:
        assert text[issue["start"] : issue["end"]] == issue["word"]


@pytest.mark.parametrize(
    "text",
    [
        "Выполнено 6 работ и затрат",
        "Наименование работ 6 шт.",
        "Наименование работ 6 и затрат",
        "Цена 1 25O руб.",
        "ИНН: Н аминование работ 6 и затрат, единица измерения",
        "ООО «Н аминование»",
        "Паспорт 1234 567890",
        "НДС 2O%",
        "№ А0-1250",
    ],
)
def test_header_rules_do_not_remove_real_numbers_or_touch_identifying_context(text):
    assert service.check_spelling(text, obvious_only=True)["issues"] == []


@pytest.mark.parametrize(
    ("text", "suggestion"), [("📎 Н аименование", "Наименование"), ("Наминование", "Наименование"), ("ра6от", "работ")]
)
def test_heuristic_dictionary_proposals_are_advisory_outside_a_complete_heading(text, suggestion):
    report = service.check_spelling(text)
    match = next(issue for issue in report["issues"] if suggestion in issue["suggestions"])
    assert not match["obvious"]
    assert text[match["start"] : match["end"]] == match["word"]
    assert service.check_spelling(text, obvious_only=True)["issues"] == []
