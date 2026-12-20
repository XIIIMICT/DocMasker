"""The trusted host must never start two strict handlers at once."""

import subprocess
import sys

import pytest

from src.scripts import start_once


@pytest.mark.parametrize("name", ["office", "pdf"])
def test_starts_only_the_requested_one_shot_service(name: str, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []

    def run(args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        return subprocess.CompletedProcess(args, 0, stdout="")

    monkeypatch.setattr(sys, "argv", ["start_once", name])
    monkeypatch.setattr(start_once.subprocess, "run", run)
    start_once.main()
    prefix = ["docker", "compose", "--profile", "strict"]
    assert calls == [
        [*prefix, "ps", "--status", "running", "-q", f"{name}-once"],
        [*prefix, "build", f"{name}-once"],
        [*prefix, "create", "--no-build", f"{name}-once"],
        [*prefix, "start", f"{name}-once"],
    ]


def test_refuses_to_replace_a_running_handler(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []

    def run(args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        return subprocess.CompletedProcess(args, 0, stdout="existing-handler\n")

    monkeypatch.setattr(sys, "argv", ["start_once", "office"])
    monkeypatch.setattr(start_once.subprocess, "run", run)
    with pytest.raises(SystemExit, match="already running"):
        start_once.main()
    assert len(calls) == 1


@pytest.mark.parametrize("arguments", [[], ["other"], ["office", "pdf"]])
def test_rejects_invalid_services_before_invoking_compose(
    arguments: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "argv", ["start_once", *arguments])
    with pytest.raises(SystemExit, match="Expected office or pdf"):
        start_once.main()


def test_create_failure_never_starts_the_handler(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []

    def run(args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        if "create" in args:
            raise subprocess.CalledProcessError(1, args)
        return subprocess.CompletedProcess(args, 0, stdout="")

    monkeypatch.setattr(sys, "argv", ["start_once", "pdf"])
    monkeypatch.setattr(start_once.subprocess, "run", run)
    with pytest.raises(subprocess.CalledProcessError):
        start_once.main()
    assert len(calls) == 3
    assert all("start" not in call for call in calls)


def test_host_service_restarts_only_after_success_and_stops_on_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []
    waits = 0

    def run(args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        nonlocal waits
        calls.append(args)
        if args[:2] == ["docker", "wait"]:
            waits += 1
            return subprocess.CompletedProcess(args, 0, stdout="0\n" if waits == 1 else "7\n")
        if "--all" in args:
            return subprocess.CompletedProcess(args, 0, stdout="a" * 64 + "\n")
        return subprocess.CompletedProcess(args, 0, stdout="")

    monkeypatch.setattr(sys, "argv", ["start_once", "office", "--service"])
    monkeypatch.setattr(start_once.subprocess, "run", run)
    with pytest.raises(SystemExit, match="automatic restart stopped"):
        start_once.main()
    assert waits == 2
    assert sum("--force-recreate" in call for call in calls) == 2
    assert sum("start" in call for call in calls) == 2


def test_host_service_rejects_an_unexpected_container_id(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []

    def run(args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        return subprocess.CompletedProcess(args, 0, stdout="not-a-container\n" if "--all" in args else "")

    monkeypatch.setattr(sys, "argv", ["start_once", "pdf", "--service"])
    monkeypatch.setattr(start_once.subprocess, "run", run)
    with pytest.raises(SystemExit, match="could not be identified"):
        start_once.main()
    assert all(call[:2] != ["docker", "wait"] for call in calls)
