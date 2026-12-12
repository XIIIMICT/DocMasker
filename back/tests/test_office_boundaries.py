"""Private storage, bounded IPC and fail-closed admission on synthetic bytes."""

import io
import json
import os
import socket
import uuid
import zipfile
from collections.abc import AsyncIterator
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Request
from httpx2 import ASGITransport, AsyncClient

from src.errors import install_error_handlers
from src.office import isolated, runner_daemon
from src.office.body_limits import OfficeBodyLimits
from src.office.errors import OfficeContentError
from src.office.isolated import OfficeNativeError
from src.office.package import sanitize_envelope
from src.office.repository import OfficeMissingError
from src.office.storage import OfficeStore


def test_zip_envelope_removes_all_old_comment_extra_and_timestamps():
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.comment = b"PRIVATE_ARCHIVE_COMMENT"
        item = zipfile.ZipInfo("word/document.xml", date_time=(2026, 12, 11, 1, 2, 4))
        item.comment = b"PRIVATE_MEMBER_COMMENT"
        item.extra = b"\xfe\xca\x04\x00abcd"
        archive.writestr(item, b"<document>masked</document>")
    with zipfile.ZipFile(io.BytesIO(sanitize_envelope(output.getvalue(), []))) as archive:
        assert not archive.comment
        item = archive.infolist()[0]
        assert not item.comment
        assert not item.extra
        assert item.date_time == (1980, 1, 1, 0, 0, 0)
        assert archive.read(item) == b"<document>masked</document>"


def test_accepted_secret_in_part_name_refuses_export():
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.writestr("word/PRIVATE_CANARY.xml", b"<masked/>")
    with pytest.raises(OfficeContentError, match="accepted_value_remains"):
        sanitize_envelope(output.getvalue(), [{"text": "PRIVATE_CANARY"}])


@pytest.mark.parametrize("name", ["../original", "/etc/passwd", "source.xlsx", "private.env", "prepared-no.docx"])
def test_private_store_fixed_names_only(tmp_path, name):
    with pytest.raises(OfficeMissingError):
        OfficeStore(tmp_path).write(str(uuid.uuid4()), name, b"canary")


def test_private_store_symlinks_fifo_and_read_bounds(tmp_path):
    store = OfficeStore(tmp_path)
    identifier = str(uuid.uuid4())
    store.write(identifier, "original", b"synthetic")
    assert store.read(identifier, "original") == b"synthetic"
    with pytest.raises(OfficeMissingError):
        store.read(identifier, "original", 2)
    path = store.path(identifier, "source.docx")
    path.symlink_to(store.path(identifier, "original"))
    with pytest.raises(OfficeMissingError):
        store.read(identifier, "source.docx")
    path.unlink()
    os.mkfifo(path)
    with pytest.raises(OfficeMissingError):
        store.read(identifier, "source.docx")
    path.unlink()
    store.delete(identifier)
    assert not store.directory(identifier).exists()
    target = tmp_path / "outside"
    target.mkdir()
    store.directory(identifier).symlink_to(target)
    with pytest.raises(OfficeMissingError):
        store.directory(identifier)


@pytest.mark.parametrize(
    "value",
    [
        None,
        "no",
        [{"sheet_index": True, "cell": "A1"}],
        [{"sheet_index": 1, "cell": "PRIVATE_VALUE"}],
        [{"sheet_index": 1, "cell": "A1", "secret": "NO"}],
        [{"sheet_index": 1, "cell": "A1"}] * 21,
    ],
)
def test_native_error_refuses_untrusted_locations(value):
    assert not OfficeNativeError("formula_target", value).locations


def test_native_error_keeps_only_safe_cell_addresses():
    assert OfficeNativeError("formula_target", [{"sheet_index": 2, "cell": "B3"}]).locations == [
        {"sheet_index": 2, "cell": "B3"}
    ]


@pytest.mark.parametrize("payload", [b"", b"short\n", b"x" * 38, b"x" * 36 + b"\nextra"])
def test_daemon_framing_refuses_partial_or_extra_bytes(payload):
    left, right = socket.socketpair()
    try:
        left.sendall(payload)
        left.shutdown(socket.SHUT_WR)
        with pytest.raises(ValueError, match=r"^$"):
            runner_daemon._receive(right)
    finally:
        left.close()
        right.close()


def test_daemon_framing_accepts_exact_opaque_id():
    left, right = socket.socketpair()
    try:
        identifier = str(uuid.uuid4())
        left.sendall((identifier + "\n").encode())
        assert runner_daemon._receive(right) == identifier
    finally:
        left.close()
        right.close()


def test_orphan_sweep_only_expired_opaque_directories(tmp_path, monkeypatch):
    monkeypatch.setattr(runner_daemon, "ROOT", tmp_path)
    old, active, unknown = tmp_path / str(uuid.uuid4()), tmp_path / str(uuid.uuid4()), tmp_path / "not-a-job"
    for path in (old, active, unknown):
        path.mkdir()
        (path / "input").write_bytes(b"synthetic")
    os.utime(old, (1, 1))
    (tmp_path / str(uuid.uuid4())).symlink_to(unknown)
    runner_daemon._sweep()
    assert not old.exists()
    assert active.exists()
    assert unknown.exists()


@pytest.mark.parametrize("value", [-1, 0, 9, 301, True, "120"])
def test_runner_rejects_invalid_limits_before_launch(tmp_path, value):
    (tmp_path / "request.json").write_text(json.dumps({"limits": {"seconds": value}}))
    with pytest.raises(ValueError, match=r"^$"):
        runner_daemon._execute(tmp_path)


def test_ipc_unavailable_has_no_unconfined_fallback_and_cleans_input(tmp_path, monkeypatch):
    settings = SimpleNamespace(
        office_runner_socket=str(tmp_path / "missing.sock"),
        masking_config_dir=str(tmp_path),
        office_job_seconds=10,
        office_job_memory_mb=256,
        office_job_cpu_seconds=5,
        office_job_disk_mb=100,
    )
    monkeypatch.setattr(isolated, "get_settings", lambda: settings)
    with pytest.raises(OfficeNativeError, match="native_unavailable"):
        isolated.run(b"synthetic", {"action": "review"})
    assert not any(path.is_dir() for path in tmp_path.iterdir())


def test_native_output_read_is_bounded_and_refuses_fifo(tmp_path):
    value = tmp_path / "native"
    value.write_bytes(b"abc")
    with pytest.raises(OfficeNativeError, match="native_disk_limit"):
        isolated._read(value, 2)
    value.unlink()
    os.mkfifo(value)
    with pytest.raises(OfficeNativeError, match="native_error"):
        isolated._read(value, 10)


def test_config_snapshot_is_allowlisted_and_has_total_bound(tmp_path, monkeypatch):
    source, job = tmp_path / "config", tmp_path / "job"
    source.mkdir()
    job.mkdir()
    (source / "labels.yaml").write_bytes(b"synthetic")
    (source / ".env").write_bytes(b"NOT_A_SERVICE_SECRET_TEST_ONLY")
    monkeypatch.setattr(isolated, "get_settings", lambda: SimpleNamespace(masking_config_dir=str(source)))
    isolated._config_snapshot(job)
    assert (job / "config/labels.yaml").read_bytes() == b"synthetic"
    assert not (job / "config/.env").exists()
    for name in ["labels.yaml", "review_types.yaml", "exceptions.example.yaml"]:
        (source / name).write_bytes(b"x" * (6 * 1024**2))
    second = tmp_path / "second"
    second.mkdir()
    with pytest.raises(OfficeNativeError, match="native_error"):
        isolated._config_snapshot(second)


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/api/office/documents"),
        ("POST", "/api/office/batches"),
        ("POST", "/api/office/restore-original"),
        ("PATCH", "/api/office/documents/id"),
    ],
)
async def test_real_streamed_body_limit_before_parser(monkeypatch, method, path):
    from src.office import body_limits

    monkeypatch.setattr(body_limits, "_LIMITS", {path: 32})
    application = FastAPI()
    application.add_middleware(OfficeBodyLimits)
    install_error_handlers(application)

    @application.api_route(path, methods=[method])
    async def consume(request: Request) -> dict:
        await request.body()
        return {"ok": True}

    async def content() -> AsyncIterator[bytes]:
        for _ in range(4):
            yield b"x" * (2 * 1024**2 if method == "PATCH" else 16)

    async with AsyncClient(transport=ASGITransport(app=application), base_url="http://test") as client:
        response = await client.request(method, path, content=content())
    assert response.status_code == 413
    assert response.json()["code"] == "file_too_large"
    assert response.json()["request_id"] == response.headers["X-Request-ID"]


async def test_partial_disk_spool_is_closed_when_stream_exceeds_limit(monkeypatch):
    import starlette.formparsers as parsers

    from src.office import body_limits

    path = "/api/office/documents"
    monkeypatch.setattr(body_limits, "_LIMITS", {path: 1280 * 1024})
    original = parsers.SpooledTemporaryFile
    opened = []

    def spool(*, max_size: int = 0, mode: str = "w+b") -> object:
        value = original(max_size=max_size, mode=mode)
        opened.append(value)
        return value

    monkeypatch.setattr(parsers, "SpooledTemporaryFile", spool)
    application = FastAPI()
    application.add_middleware(OfficeBodyLimits)
    install_error_handlers(application)

    @application.post(path)
    async def consume(request: Request) -> dict:
        await request.form()
        return {"ok": True}

    async def chunks() -> AsyncIterator[bytes]:
        yield (
            b'--office-test\r\nContent-Disposition: form-data; name="file"; filename="synthetic.docx"\r\nContent-Type: application/octet-stream\r\n\r\n'
            + b"x" * (1100 * 1024)
        )
        yield b"x" * (512 * 1024) + b"\r\n--office-test--\r\n"

    async with AsyncClient(transport=ASGITransport(app=application), base_url="http://test") as client:
        response = await client.post(
            path, content=chunks(), headers={"Content-Type": "multipart/form-data; boundary=office-test"}
        )
    assert response.status_code == 413
    assert opened
    assert all(value.closed for value in opened)
    assert any(value._rolled for value in opened)
