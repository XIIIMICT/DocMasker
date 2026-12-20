"""Unix-socket protocol and refusal boundaries. No desktop converter is started."""

import socket
import time
from types import SimpleNamespace

import pytest
from rtf_fixtures import supported_docx

from src.office import rtf_client, rtf_runner, rtf_wire
from src.office.errors import OfficeContentError


@pytest.mark.parametrize(
    ("ready", "action", "size", "response"),
    [
        (True, rtf_wire.PROBE, 0, rtf_wire.OK),
        (False, rtf_wire.PROBE, 0, rtf_wire.UNAVAILABLE),
        (False, rtf_wire.CONVERT, 16, rtf_wire.UNAVAILABLE),
        (True, 99, 0, rtf_wire.INVALID),
        (True, rtf_wire.PROBE, 1, rtf_wire.INVALID),
        (True, rtf_wire.CONVERT, 0, rtf_wire.INVALID),
        (True, rtf_wire.CONVERT, rtf_wire.MAX_INPUT + 1, rtf_wire.INVALID),
    ],
)
def test_dispatch_checks_operation_and_size_before_parsing(ready, action, size, response, monkeypatch):
    monkeypatch.setattr(rtf_runner, "check_peer", lambda _: None)
    monkeypatch.setattr(rtf_runner, "_execute", lambda *_: pytest.fail("unexpected native execution"))
    reader, writer = socket.socketpair()
    with reader, writer:
        reader.sendall(rtf_wire.HEADER.pack(rtf_wire.MAGIC, action, size))
        rtf_runner._dispatch(writer, ready=ready)
        assert rtf_wire.header(reader, time.monotonic() + 2) == (response, 0)


def test_wrong_handler_version_ends_connection(monkeypatch):
    monkeypatch.setattr(rtf_runner, "check_peer", lambda _: None)
    reader, writer = socket.socketpair()
    with reader, writer:
        reader.sendall(rtf_wire.HEADER.pack(b"obsolete", rtf_wire.PROBE, 0))
        rtf_runner._dispatch(writer, ready=True)
        with pytest.raises(ConnectionError):
            rtf_wire.header(reader, time.monotonic() + 2)


def test_refuse_unverified_peer_before_reading(monkeypatch):
    def deny(_) -> None:
        raise PermissionError

    monkeypatch.setattr(rtf_runner, "check_peer", deny)
    monkeypatch.setattr(rtf_runner, "header", lambda *_: pytest.fail("unexpected request parsing"))
    reader, writer = socket.socketpair()
    with reader, writer:
        rtf_runner._dispatch(writer, ready=True)
        with pytest.raises(ConnectionError):
            rtf_wire.header(reader, time.monotonic() + 2)


def test_only_one_conversion_and_no_extra_queue(monkeypatch):
    monkeypatch.setattr(rtf_runner, "check_peer", lambda _: None)
    monkeypatch.setattr(rtf_runner, "_execute", lambda *_: pytest.fail("unexpected native execution"))
    reader, writer = socket.socketpair()
    with reader, writer, rtf_runner._BUSY:
        reader.sendall(rtf_wire.HEADER.pack(rtf_wire.MAGIC, rtf_wire.CONVERT, 12))
        rtf_runner._dispatch(writer, ready=True)
        assert rtf_wire.header(reader, time.monotonic() + 2) == (rtf_wire.UNAVAILABLE, 0)


def test_conversion_protocol_returns_exact_bounded_bytes(monkeypatch):
    monkeypatch.setattr(rtf_runner, "check_peer", lambda _: None)
    source = rb"{\rtf1 Synthetic}"
    converted = supported_docx("Synthetic")

    def execute(incoming, _connection) -> tuple[int, bytes]:
        assert incoming == source
        return rtf_wire.OK, converted

    monkeypatch.setattr(rtf_runner, "_execute", execute)
    reader, writer = socket.socketpair()
    with reader, writer:
        reader.sendall(rtf_wire.HEADER.pack(rtf_wire.MAGIC, rtf_wire.CONVERT, len(source)) + source)
        rtf_runner._dispatch(writer, ready=True)
        deadline = time.monotonic() + 5
        assert rtf_wire.header(reader, deadline) == (rtf_wire.OK, len(converted))
        assert rtf_wire.receive(reader, len(converted), deadline=deadline) == converted
        assert rtf_runner._BUSY.acquire(timeout=2)
        rtf_runner._BUSY.release()


def test_receive_cancels_and_times_out():
    class CheckpointError(Exception):
        pass

    def stop() -> None:
        raise CheckpointError

    reader, writer = socket.socketpair()
    with reader, writer:
        with pytest.raises(TimeoutError):
            rtf_wire.receive(reader, 8, deadline=time.monotonic() - 0.1)
        with pytest.raises(CheckpointError):
            rtf_wire.receive(reader, 8, deadline=time.monotonic() + 5, checkpoint=stop)


def test_client_refuses_missing_socket_and_non_socket(monkeypatch, tmp_path):
    path = tmp_path / "fake.sock"
    monkeypatch.setattr(rtf_client, "get_settings", lambda: SimpleNamespace(office_runner_socket=str(path)))
    assert not rtf_client.rtf_available()
    path.touch(mode=0o600)
    assert not rtf_client.rtf_available()
    with pytest.raises(OfficeContentError, match="native_unavailable"):
        rtf_client.convert_rtf(rb"{\rtf1 Synthetic}")


@pytest.mark.parametrize("source", [b"", b"PK", rb"{\rtf1{\object test}}", rb"{\rtf1{\field{\fldinst INCLUDETEXT x}}}"])
def test_worker_prohibits_native_processing_before_preflight(source, monkeypatch):
    monkeypatch.setattr(rtf_client, "_exchange", lambda *_: pytest.fail("sent unsupported content"))
    with pytest.raises(OfficeContentError, match=r"unsupported_rtf|rtf_active_content"):
        rtf_client.convert_rtf(source)


def test_size_boundary_rejects_before_parsing(monkeypatch):
    monkeypatch.setattr(rtf_client, "MAX_INPUT", 5)
    monkeypatch.setattr(rtf_client, "_exchange", lambda *_: pytest.fail("sent oversized content"))
    with pytest.raises(OfficeContentError, match="file_too_large"):
        rtf_client.convert_rtf(rb"{\rtf1 text}")


def test_worker_rechecks_untrusted_returned_document(monkeypatch):
    monkeypatch.setattr(rtf_client, "_exchange", lambda *_: b"bad")
    with pytest.raises(OfficeContentError, match="conversion_failed"):
        rtf_client.convert_rtf(rb"{\rtf1 text}")


def test_refuse_changed_content_before_review(monkeypatch):
    monkeypatch.setattr(rtf_client, "_exchange", lambda *_: supported_docx("extra"))
    with pytest.raises(OfficeContentError, match="conversion_mismatch"):
        rtf_client.convert_rtf(rb"{\rtf1 text}")
