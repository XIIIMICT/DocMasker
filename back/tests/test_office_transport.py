"""Actual private Unix transport with synthetic peer responses, not parser execution."""

import json
import shutil
import socket
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

import pytest

from src.jobs.worker import CancelledError
from src.office import isolated
from src.office.isolated import OfficeNativeError


@pytest.fixture
def tmp_path():
    # macOS pytest's descriptive paths exceed the Unix socket path limit.
    with tempfile.TemporaryDirectory(prefix="office-ipc-", dir="/tmp") as name:
        yield Path(name)


@contextmanager
def peer(tmp_path, monkeypatch, *, meta=None, response=None, files=None, cancel=False, disconnect=False):
    settings = SimpleNamespace(
        office_runner_socket=str(tmp_path / "runner.sock"),
        masking_config_dir=str(tmp_path),
        office_job_seconds=10,
        office_job_memory_mb=256,
        office_job_cpu_seconds=5,
        office_job_disk_mb=100,
    )
    monkeypatch.setattr(isolated, "get_settings", lambda: settings)
    errors = []
    acknowledged_cancel = []
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(settings.office_runner_socket)
    server.listen(1)
    server.settimeout(3)

    def serve() -> None:
        try:
            connection, _ = server.accept()
            with connection:
                identifier = connection.recv(64).decode().strip()
                directory = tmp_path / identifier
                for name, value in (files or {}).items():
                    (directory / name).write_bytes(value)
                (directory / "response.json").write_text(json.dumps({"ok": True} if response is None else response))
                if disconnect:
                    return
                if cancel:
                    for _ in range(100):
                        if (directory / "cancel").exists():
                            acknowledged_cancel.append(True)
                            break
                        threading.Event().wait(0.01)
                connection.sendall(json.dumps({"ok": True} if meta is None else meta).encode() + b"\n")
        except Exception as error:  # noqa: BLE001 - test thread reports only exception type
            errors.append(type(error).__name__)

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    try:
        yield acknowledged_cancel
    finally:
        thread.join(timeout=4)
        server.close()
        assert not thread.is_alive()
        assert not errors
        assert not any(path.is_dir() for path in tmp_path.iterdir())


@pytest.mark.parametrize(
    "meta", [{"ok": False, "code": "native_timeout"}, {"ok": False, "code": "PRIVATE_UNKNOWN"}, [], {"ok": 1}]
)
def test_untrusted_acknowledgement_is_safe_and_cleans(tmp_path, monkeypatch, meta):
    with peer(tmp_path, monkeypatch, meta=meta), pytest.raises(OfficeNativeError, match=r"native_timeout|native_error"):
        isolated.run(b"synthetic", {"action": "review"})


@pytest.mark.parametrize("response", [[], {"ok": False}, {"ok": False, "code": "PRIVATE_UNKNOWN"}])
def test_untrusted_child_response_does_not_echo_details(tmp_path, monkeypatch, response):
    with peer(tmp_path, monkeypatch, response=response), pytest.raises(OfficeNativeError, match="native_error"):
        isolated.run(b"synthetic", {"action": "review"})


def test_child_refusal_keeps_only_validated_formula_coordinates(tmp_path, monkeypatch):
    response = {"ok": False, "code": "formula_target", "locations": [{"sheet_index": 1, "cell": "B2"}]}
    with peer(tmp_path, monkeypatch, response=response):
        with pytest.raises(OfficeNativeError, match="formula_target") as caught:
            isolated.run(b"synthetic", {"action": "confirm"})
        assert caught.value.locations == response["locations"]


@pytest.mark.parametrize("operation", ["review", "confirm"])
def test_complete_bounded_output_is_the_only_success(tmp_path, monkeypatch, operation):
    files = {"source.docx": b"synthetic"}
    if operation == "review":
        files["review.json"] = b"{}"
    else:
        files |= {"masked.docx": b"masked", "mapping.yaml": b"{}", "binding.json": b"{}"}
    with peer(tmp_path, monkeypatch, files=files):
        assert isolated.run(b"synthetic", {"action": operation}) == files


def test_missing_output_cannot_be_a_partial_success(tmp_path, monkeypatch):
    with (
        peer(tmp_path, monkeypatch, files={"source.docx": b"synthetic"}),
        pytest.raises(OfficeNativeError, match="native_unavailable"),
    ):
        isolated.run(b"synthetic", {"action": "confirm"})


def test_batch_reads_only_fixed_member_artifacts(tmp_path, monkeypatch):
    inventory = {"entries": [{"index": 0, "artifact": "entry-000.input"}, {"index": 1, "artifact": None}]}
    files = {"batch.json": json.dumps(inventory).encode(), "entry-000.input": b"synthetic"}
    with peer(tmp_path, monkeypatch, files=files):
        assert isolated.run(b"synthetic", {"action": "batch"}) == files


@pytest.mark.parametrize(
    "entries",
    [
        "wrong",
        [{}] * 21,
        [{"index": True, "artifact": "entry-001.input"}],
        [{"index": 0, "artifact": "../original"}],
        [{"index": 20, "artifact": "entry-020.input"}],
    ],
)
def test_untrusted_batch_inventory_cannot_read_other_paths(tmp_path, monkeypatch, entries):
    with (
        peer(tmp_path, monkeypatch, files={"batch.json": json.dumps({"entries": entries}).encode()}),
        pytest.raises(OfficeNativeError, match="invalid_document"),
    ):
        isolated.run(b"synthetic", {"action": "batch"})


def test_cancellation_waits_for_peer_ack_then_removes_scratch(tmp_path, monkeypatch):
    def cancelled() -> None:
        raise CancelledError

    with peer(tmp_path, monkeypatch, cancel=True) as acknowledged:
        with pytest.raises(CancelledError):
            isolated.run(b"synthetic", {"action": "review"}, checkpoint=cancelled)
        assert acknowledged == [True]


def test_disconnect_keeps_cancellation_for_native_orphan_cleanup(tmp_path, monkeypatch):
    with peer(tmp_path, monkeypatch, files={"policy.json": b"{}"}, disconnect=True):
        with pytest.raises(OfficeNativeError, match="native_error"):
            isolated.run(b"synthetic", {"action": "review"})
        directories = [path for path in tmp_path.iterdir() if path.is_dir()]
        assert len(directories) == 1
        assert (directories[0] / "cancel").is_file()
        shutil.rmtree(directories[0])


def test_oversized_decisions_are_refused_before_connect(tmp_path, monkeypatch):
    settings = SimpleNamespace(
        office_runner_socket=str(tmp_path / "unused.sock"),
        masking_config_dir=str(tmp_path),
        office_job_seconds=10,
        office_job_memory_mb=256,
        office_job_cpu_seconds=5,
        office_job_disk_mb=100,
    )
    monkeypatch.setattr(isolated, "get_settings", lambda: settings)
    with pytest.raises(OfficeNativeError, match="invalid_document"):
        isolated.run(b"synthetic", {"action": "confirm", "decisions": "x" * (4 * 1024**2)})
    assert not any(path.is_dir() for path in tmp_path.iterdir())


@pytest.mark.parametrize("configured", [True, False])
def test_strict_missing_never_contacts_normal_runner(tmp_path, monkeypatch, configured):
    regular = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    with regular:
        normal = tmp_path / "runner.sock"
        regular.bind(str(normal))
        regular.listen()
        regular.settimeout(0)
        settings = SimpleNamespace(
            office_runner_socket=str(normal),
            strict_runner_socket=str(tmp_path / "once.sock") if configured else None,
            masking_config_dir=str(tmp_path),
            office_job_seconds=10,
            office_job_memory_mb=256,
            office_job_cpu_seconds=5,
            office_job_disk_mb=100,
        )
        monkeypatch.setattr(isolated, "get_settings", lambda: settings)
        with pytest.raises(OfficeNativeError, match="native_unavailable"):
            isolated.run(b"synthetic", {"action": "review", "strict": True})
        with pytest.raises(BlockingIOError):
            regular.accept()
        assert list(tmp_path.iterdir()) == [normal]
