"""Supervisor resource decisions with an instrumented synthetic process family."""

import json
from types import SimpleNamespace

import pytest

from src.office import runner_daemon


@pytest.mark.parametrize("failure", ["none", "cancel", "wall", "memory", "children", "cpu", "disk", "exit"])
def test_monitored_process_family_is_always_reaped(tmp_path, monkeypatch, failure):
    (tmp_path / "request.json").write_text(json.dumps({"limits": {"disk": 100 * 1024**2}}))
    if failure == "cancel":
        (tmp_path / "cancel").touch()
    if failure == "disk":
        with (tmp_path / "sparse").open("wb") as stream:
            stream.truncate(101 * 1024**2)
    killed = []
    observed = {}

    class Process:
        pid = 123456789
        returncode = 1 if failure == "exit" else 0
        polls = 0

        def poll(self) -> int | None:
            self.polls += 1
            return self.returncode if self.polls > 1 else None

        def wait(self, *, timeout) -> int:
            observed["reaped"] = True
            return self.returncode

    def start(*args: object, **kwargs: object) -> Process:
        observed.update(kwargs)
        return Process()

    family = SimpleNamespace(
        children=lambda **_: [family] * 17 if failure == "children" else [],
        is_running=lambda: True,
        memory_info=lambda: SimpleNamespace(rss=2 * 1024**3 if failure == "memory" else 1024),
        cpu_times=lambda: SimpleNamespace(user=121 if failure == "cpu" else 0, system=0),
    )
    monkeypatch.setattr(runner_daemon.subprocess, "Popen", start)
    monkeypatch.setattr(runner_daemon.psutil, "Process", lambda _pid: family)
    monkeypatch.setattr(runner_daemon.os, "killpg", lambda pid, sig: killed.append((pid, sig)))
    monkeypatch.setattr(runner_daemon.time, "sleep", lambda _: None)
    if failure == "wall":
        ticks = iter([0, 121, 122])
        monkeypatch.setattr(runner_daemon.time, "monotonic", lambda: next(ticks))
    result = runner_daemon._execute(tmp_path)
    expected = {
        "none": "ok",
        "cancel": "cancelled",
        "wall": "native_timeout",
        "memory": "native_memory_limit",
        "children": "native_memory_limit",
        "cpu": "native_timeout",
        "disk": "native_disk_limit",
        "exit": "native_error",
    }[failure]
    assert result["code"] == expected
    assert observed["reaped"] is True
    assert killed
    assert observed["close_fds"] is True
    assert observed["start_new_session"] is True
    assert set(observed["env"]) == {
        "PATH",
        "HOME",
        "TMPDIR",
        "LANG",
        "LC_ALL",
        "PYTHONUTF8",
        "PYTHONDONTWRITEBYTECODE",
        "OPENBLAS_NUM_THREADS",
        "OMP_NUM_THREADS",
        "SAL_USE_VCLPLUGIN",
        "SAL_DISABLE_OPENCL",
        "MASKING_CONFIG_DIR",
    }
