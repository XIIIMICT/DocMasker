"""The seed guard must fail closed before any container or database is touched."""

from __future__ import annotations

import sys

import pytest

from src.scripts.check_seed_guard import GATE_EXIT, main, render


def _render(env: dict[str, str], mode: str, capsys: pytest.CaptureFixture[str]) -> tuple[int, str, str]:
    code = render(env, mode, sys.stdout)
    out, err = capsys.readouterr()
    return code, out, err


def test_seed_mode_requires_allow_seed(capsys: pytest.CaptureFixture[str]) -> None:
    code, out, err = _render({}, "seed", capsys)
    assert code == GATE_EXIT == 2
    assert "mode                 : seed" in out
    assert "ALLOW_SEED           : unset" in out
    assert "ERROR: ALLOW_SEED=1 is required for ANY seed" in out
    assert "never in .env" in out
    assert "Refusing to run the seed." in out
    assert err == ""


def test_seed_mode_accepts_explicit_opt_in(capsys: pytest.CaptureFixture[str]) -> None:
    code, out, err = _render({"ALLOW_SEED": "1"}, "seed", capsys)
    assert code == 0
    assert "Seed guard OK" in out
    assert err == ""


@pytest.mark.parametrize("value", ["", "0", "true", "TRUE", " 1 "])
def test_seed_mode_rejects_anything_but_exact_one(value: str, capsys: pytest.CaptureFixture[str]) -> None:
    code, out, _ = _render({"ALLOW_SEED": value}, "seed", capsys)
    assert code == 2
    assert "ERROR: ALLOW_SEED=1" in out


def test_guard_never_prints_a_dsn_password(capsys: pytest.CaptureFixture[str]) -> None:
    env = {"ALLOW_SEED": "1", "DATABASE_URL": "postgresql+psycopg://dm:super-secret-value@db.example.org/dm"}
    code, out, err = _render(env, "seed", capsys)
    assert code == 0
    assert "super-secret-value" not in out + err


def test_reset_mode_requires_all_three_opt_ins(capsys: pytest.CaptureFixture[str]) -> None:
    code, out, _ = _render({"ALLOW_SEED": "1", "ALLOW_SEED_RESET": "1"}, "reset", capsys)
    assert code == 2
    assert "ERROR: ALLOW_SEED_RESET" not in out
    assert "ERROR: SEED_BACKUP_VERIFIED=1 is required" in out


def test_reset_mode_without_allow_seed_still_fails(capsys: pytest.CaptureFixture[str]) -> None:
    code, out, _ = _render({"ALLOW_SEED_RESET": "1", "SEED_BACKUP_VERIFIED": "1"}, "reset", capsys)
    assert code == 2
    assert "ERROR: ALLOW_SEED=1 is required for ANY seed" in out


def test_reset_mode_without_allow_seed_reset_fails(capsys: pytest.CaptureFixture[str]) -> None:
    code, out, _ = _render({"ALLOW_SEED": "1", "SEED_BACKUP_VERIFIED": "1"}, "reset", capsys)
    assert code == 2
    assert "ALLOW_SEED_RESET     : unset" in out
    assert "ERROR: ALLOW_SEED_RESET=1 is required" in out


def test_reset_mode_accepts_verified_backup_acknowledgement(capsys: pytest.CaptureFixture[str]) -> None:
    env = {"ALLOW_SEED": "1", "ALLOW_SEED_RESET": "1", "SEED_BACKUP_VERIFIED": "1"}
    code, out, err = _render(env, "reset", capsys)
    assert code == 0
    assert "mode                 : reset" in out
    assert "SEED_BACKUP_VERIFIED : set" in out
    assert err == ""


def test_external_target_needs_no_local_opt_in_at_the_guard(capsys: pytest.CaptureFixture[str]) -> None:
    # ALLOW_LOCAL_DB is the migration preflight's gate, not the seed guard's.
    code, _, err = _render({"ALLOW_SEED": "1"}, "seed", capsys)
    assert code == 0
    assert err == ""


def test_main_reads_process_environment(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.delenv("ALLOW_SEED", raising=False)
    monkeypatch.delenv("ALLOW_SEED_RESET", raising=False)
    monkeypatch.delenv("SEED_BACKUP_VERIFIED", raising=False)
    assert main([]) == 2
    assert "Refusing to run the seed." in capsys.readouterr().out
    monkeypatch.setenv("ALLOW_SEED", "1")
    assert main(["--mode", "seed"]) == 0


def test_main_rejects_unknown_mode() -> None:
    with pytest.raises(SystemExit) as exc:
        main(["--mode", "downgrade-base"])
    assert exc.value.code == 2
