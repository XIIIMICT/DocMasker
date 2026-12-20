"""Offline spelling suggestions remain advisory and never expose user text."""

import subprocess

import pytest

from src.pdf_to_docx import spelling


def test_hunspell_protocol_keeps_words_bound_to_responses(monkeypatch) -> None:
    seen: list[dict[str, object]] = []

    def run(_args: object, **kwargs: object) -> subprocess.CompletedProcess[bytes]:
        seen.append(kwargs)
        return subprocess.CompletedProcess([], 0, "@(#) synthetic\n& колнчество 1 0: количество\n\n*\n".encode(), b"")

    monkeypatch.setattr(spelling.subprocess, "run", run)
    assert spelling._choices(["колнчество", "слово"]) == [["количество"], None]
    assert seen[0]["input"] == "^колнчество\n^слово\n".encode()
    environment = seen[0]["env"]
    assert isinstance(environment, dict)
    assert "AUTH_SECRET" not in environment


def test_hunspell_bad_protocol_is_not_silently_accepted(monkeypatch) -> None:
    monkeypatch.setattr(
        spelling.subprocess, "run", lambda *_args, **_kwargs: subprocess.CompletedProcess([], 0, b"bad", b"")
    )
    with pytest.raises(OSError, match="spelling_protocol"):
        spelling._choices(["слово"])


def test_suggestions_do_not_touch_numbers_identifiers_or_names(monkeypatch) -> None:
    monkeypatch.setattr(spelling, "_choices", lambda words: [["количество"] for _ in words])
    result = spelling.check_spelling("📎 колнчество\nИНН 7700000000")
    issues = result["issues"]
    assert len(issues) == 1
    assert issues[0]["word"] == "колнчество"
    assert issues[0]["suggestions"] == ["количество"]
    assert issues[0]["obvious"] is False
    assert result["skipped_words"] > 0


def test_obvious_repairs_are_limited_and_explicit(monkeypatch) -> None:
    monkeypatch.setattr(spelling, "_choices", lambda words: [[] for _ in words])
    result = spelling.check_spelling("догов0р", obvious_only=True)
    assert result["issues"][0]["suggestions"] == ["договор"]
    assert result["issues"][0]["obvious"] is True
    assert spelling.check_spelling("ИНН догов0р", obvious_only=True)["issues"] == []
    assert spelling._distance("аб", "ба") == 1
