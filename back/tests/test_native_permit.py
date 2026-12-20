"""Physical reservations survive peer loss and ambiguous supervisor death."""

import fcntl
import io
import os
import socket
from collections.abc import Generator
from typing import Never

import pytest

from src.native_permit import guarded, receive_permits, send_permits


def test_runner_keeps_exact_open_description_after_sender_dies(tmp_path):
    path = tmp_path / "permit"
    left, right = socket.socketpair()
    with left, right:
        with path.open("a+b") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            send_permits(left, (lock.fileno(),))
        with receive_permits(right) as descriptors, path.open("rb+") as competitor:
            with pytest.raises(BlockingIOError):
                fcntl.flock(competitor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with guarded(descriptors):
                assert path.read_bytes() == b"1"
            assert path.read_bytes() == b""
        with path.open("rb+") as competitor:
            fcntl.flock(competitor, fcntl.LOCK_EX | fcntl.LOCK_NB)


def test_unclean_native_exit_keeps_slot_quarantined(tmp_path):
    with (tmp_path / "permit").open("a+b") as lock:
        descriptors = (lock.fileno(),)
        with pytest.raises(RuntimeError), guarded(descriptors):
            raise RuntimeError
        assert os.fstat(lock.fileno()).st_size == 1
        with pytest.raises(BlockingIOError), guarded(descriptors):
            pytest.fail("unconfirmed native exit must refuse reuse")


def test_two_global_native_slots_and_cross_family_limits(tmp_path):
    from src.config import Settings
    from src.jobs.physical import held, try_acquire

    settings = Settings(JOBS_DIR=str(tmp_path))
    office = try_acquire(settings, "office", "enhanced", 0)
    pdf = try_acquire(settings, "pdf", "strict", 0)
    assert office
    assert pdf
    try:
        assert held(settings, "pdf", "strict", 0)
        assert not try_acquire(settings, "office", "enhanced", 1)
        office.close()
        assert not try_acquire(settings, "pdf", "basic", 0)
        assert not try_acquire(settings, "office", "strict", 0)
        second = try_acquire(settings, "office", "enhanced", 1)
        assert second
        second.close()
    finally:
        office.close()
        pdf.close()
    assert not held(settings, "pdf", "strict", 0)


def test_enhanced_second_slot_selects_dedicated_root(tmp_path):
    from src.config import Settings
    from src.jobs.physical import PhysicalGuard
    from src.office.isolated import _physical_socket

    first = tmp_path / "first" / "runner.sock"
    second = tmp_path / "second" / "runner.sock"
    settings = Settings(ENHANCED_RUNNER_SOCKET_2=str(second))
    guard = PhysicalGuard("office", "enhanced", 1, ())
    assert _physical_socket(first, guard, settings) == second
    settings.enhanced_runner_socket_2 = str(first)
    with pytest.raises(ValueError, match="native_unavailable"):
        _physical_socket(first, guard, settings)


def test_local_pdf_supervisor_only_passes_permits_to_monitor(tmp_path, monkeypatch):
    import subprocess

    from src.jobs.physical import PhysicalGuard
    from src.pdf_ocr import local_monitor

    seen = {}
    guard = PhysicalGuard("pdf", "basic", 0, (77,))

    class Fake:
        stdin = io.BytesIO()

        def wait(self, **_kwargs: object) -> int:
            return 0

    def fake(argv, **kwargs: object) -> Fake:
        seen.update(argv=argv, **kwargs)
        return Fake()

    monkeypatch.setattr(subprocess, "Popen", fake)
    with local_monitor.monitored(["synthetic"], tmp_path, guard, 78):
        assert seen["pass_fds"] == (77, 78)
        assert seen["stdin"] == subprocess.PIPE
        assert "DATABASE_URL" not in seen["env"]
        assert "src.pdf_ocr.local_monitor" in seen["argv"]


def test_second_daemon_cannot_replace_live_listener(tmp_path):
    from src.office.runner_daemon import _listener_ownership

    marker = tmp_path / ".runner-alive"
    with _listener_ownership(tmp_path), marker.open("rb") as probe:
        with pytest.raises(BlockingIOError):
            fcntl.flock(probe, fcntl.LOCK_SH | fcntl.LOCK_NB)
        with pytest.raises(BlockingIOError), _listener_ownership(tmp_path):
            pytest.fail("a second daemon replaced an occupied root")
    with marker.open("rb") as probe:
        fcntl.flock(probe, fcntl.LOCK_SH | fcntl.LOCK_NB)


def test_basic_batch_restore_acquires_global_admission_before_keyring(monkeypatch):
    from src.errors import ApiError
    from src.jobs import capacity
    from src.office import router

    observed = []

    def busy(_settings: object, family: str, profile: str, *, format_group: str) -> Never:
        observed.append((family, profile, format_group))
        msg = "processing_busy"
        raise ApiError(msg, "Занято.", 429)

    monkeypatch.setattr(capacity, "native_operation", busy)
    monkeypatch.setattr(router, "keyring", lambda: pytest.fail("busy capacity must not open keyring"))
    with pytest.raises(ApiError):
        router._restore_batch(b"synthetic")
    assert observed == [("generic", "basic", "zip")]


def test_dictionary_helper_cannot_start_without_admission(monkeypatch):
    from src.errors import ApiError
    from src.jobs import capacity
    from src.pdf_to_docx import spelling

    def busy(*_args: object, **_kwargs: object) -> Never:
        msg = "processing_busy"
        raise ApiError(msg, "Занято.", 429)

    monkeypatch.setattr(capacity, "native_operation", busy)
    monkeypatch.setattr(spelling.subprocess, "run", lambda *_a, **_k: pytest.fail("dictionary launched"))
    with pytest.raises(ApiError):
        spelling._choices(["пример"])


def test_offline_reconciliation_refuses_any_live_permit_without_partial_release(tmp_path):
    from src.native_permit import reconcile_offline

    directory = tmp_path / ".native-capacity"
    directory.mkdir()
    first = directory / "office-enhanced-0"
    second = directory / "native-0"
    first.write_bytes(b"1")
    second.write_bytes(b"1")
    with second.open("rb+") as live:
        fcntl.flock(live, fcntl.LOCK_EX)
        with pytest.raises(BlockingIOError):
            reconcile_offline(tmp_path)
        assert first.read_bytes() == b"1"
    assert reconcile_offline(tmp_path) == 2
    assert first.read_bytes() == b""
    assert second.read_bytes() == b""


def test_physical_directory_must_be_owned_private_spool_directory(tmp_path):
    from src.config import Settings
    from src.jobs.physical import try_acquire

    outside = tmp_path / "other"
    outside.mkdir()
    (tmp_path / ".native-capacity").symlink_to(outside, target_is_directory=True)
    with pytest.raises(OSError):  # noqa: PT011 - nofollow returns ENOTDIR or ELOOP by platform
        try_acquire(Settings(JOBS_DIR=str(tmp_path)), "office", "enhanced", 0)
    assert not list(outside.iterdir())


def test_reused_guard_description_has_single_reconcilable_marker(tmp_path):
    path = tmp_path / "permit"
    with path.open("w+b") as stream:
        for _ in range(2):
            with guarded((stream.fileno(),)):
                assert path.read_bytes() == b"1"


@pytest.fixture
def archive_authority(monkeypatch):
    from contextlib import nullcontext
    from types import SimpleNamespace

    from src.office import batches, service
    from src.office.repository import OfficeConflictError, OfficeMissingError

    entry = {"document_id": "synthetic", "state": "confirmed", "kind": "docx", "index": 0}

    def state(_identifier: str) -> dict:
        if entry["state"] == "missing":
            raise OfficeMissingError
        return {"entries": [entry]}

    def download(*_args: object, **_kwargs: object) -> dict:
        if entry["state"] == "missing":
            raise OfficeMissingError
        if entry["state"] != "confirmed":
            raise OfficeConflictError
        return entry

    def no_read(*_args: object) -> Never:
        pytest.fail("read a prepared artifact without admission")

    store = SimpleNamespace(lock=lambda *_: nullcontext(), read=no_read)
    repo = SimpleNamespace(get=lambda *_: entry, download=download)
    monkeypatch.setattr(batches, "enabled", lambda: None)
    monkeypatch.setattr(batches, "state", state)
    monkeypatch.setattr(batches, "get", lambda *_: {})
    monkeypatch.setattr(batches, "office_store", lambda: store)
    monkeypatch.setattr(service, "enabled", lambda: None)
    monkeypatch.setattr(service, "actor", lambda: "owner")
    monkeypatch.setattr(service, "reconcile", lambda *_: entry)
    monkeypatch.setattr(service, "office_repository", lambda: repo)
    monkeypatch.setattr(service, "office_store", lambda: store)
    return entry


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["batches/b/result", "batches/b/package", "documents/d/archive"])
@pytest.mark.parametrize(("state", "expected"), [("processing", 409), ("missing", 404), ("confirmed", 429)])
async def test_office_archive_validation_precedes_saturated_capacity(
    monkeypatch, archive_authority, operation, state, expected
):
    from httpx2 import ASGITransport, AsyncClient

    from src.errors import ApiError
    from src.jobs import capacity
    from src.main import app

    archive_authority["state"] = state
    calls = []

    def busy(_settings: object, family: str, profile: str, *, format_group: str) -> Never:
        calls.append((family, profile, format_group))
        msg = "processing_busy"
        raise ApiError(msg, "Занято.", 429)

    monkeypatch.setattr(capacity, "native_operation", busy)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        url = "/api/office/" + operation
        response = (
            await client.post(url, json={"documents": ["synthetic"]})
            if operation.endswith("package")
            else await client.get(url)
        )
    assert response.status_code == expected
    assert calls == ([("generic", "basic", "zip")] if state == "confirmed" else [])


def test_spelling_guardian_gets_separate_control_and_text_channels(monkeypatch):
    from src.pdf_to_docx import spelling

    def inspect(argv, payload, *, descriptors: tuple[int, ...]) -> bytes:
        assert argv[2] == "src.pdf_to_docx.spelling"
        assert argv[3] == "9"
        assert argv[4] == str(descriptors[1])
        assert descriptors[0] == 9
        assert payload == b"^synthetic\n"
        return b"synthetic"

    monkeypatch.setattr(spelling, "_dictionary", inspect)
    assert spelling._guarded_dictionary(b"^synthetic\n", (9,)) == b"synthetic"


def test_batch_package_reuses_one_zip_reservation_for_every_child(monkeypatch, archive_authority):
    import contextlib
    import zipfile

    from src.config import Settings
    from src.jobs import capacity, dependencies
    from src.jobs.physical import PhysicalGuard, current_guard
    from src.office import batches, service

    claims = []
    guard = PhysicalGuard("generic", "basic", 0, (99,))
    settings = Settings(
        PARALLEL_PROCESSING=True,
        ENHANCED_RUNNER_SOCKET="/first/runner.sock",
        ENHANCED_RUNNER_SOCKET_2="/second/runner.sock",
    )

    @contextlib.contextmanager
    def direct(*_args: object, **_kwargs: object) -> Generator[PhysicalGuard]:
        claims.append(1)
        with guard.activate():
            yield guard

    def artifact(child: str, _store: object, _row: dict) -> tuple[bytes, str, str]:
        assert current_guard.get() is guard
        pair = io.BytesIO()
        with zipfile.ZipFile(pair, "w") as archive:
            archive.writestr("document.docx", child.encode())
            archive.writestr("keys.yaml", b"synthetic")
        return pair.getvalue(), "", ""

    monkeypatch.setattr(service, "get_settings", lambda: settings)
    monkeypatch.setattr(service, "enabled", lambda: None)
    monkeypatch.setattr(service, "_archive", artifact)
    monkeypatch.setattr(dependencies, "job_repository", object)
    monkeypatch.setattr(capacity, "direct_reservation", direct)
    entries = [
        {"document_id": child, "index": index, "state": "confirmed", "kind": "docx"}
        for index, child in enumerate(("a", "b"))
    ]
    monkeypatch.setattr(batches, "state", lambda _id: {"entries": entries})
    with zipfile.ZipFile(io.BytesIO(batches.export_package("synthetic", ["a", "b"]))) as archive:
        assert archive.read("document-001.docx") == b"a"
        assert archive.read("document-002.docx") == b"b"
    assert claims == [1]


@pytest.mark.parametrize("operation", ["batch_result", "batch_package", "single_archive"])
def test_office_archive_revocation_during_admission_prevents_reads(monkeypatch, archive_authority, operation):
    import contextlib

    from src.office import batches, service
    from src.office.repository import OfficeMissingError

    @contextlib.contextmanager
    def revoke() -> Generator[None]:
        assert archive_authority["state"] == "confirmed"
        archive_authority["state"] = "missing"
        yield

    def check_parent(*_args: object) -> dict:
        if archive_authority["state"] == "missing":
            raise OfficeMissingError
        return {}

    monkeypatch.setattr(service, "archive_budget", revoke)
    monkeypatch.setattr(batches, "get", check_parent)
    operations = {
        "batch_result": lambda: batches.export("synthetic"),
        "batch_package": lambda: batches.export_package("synthetic", ["synthetic"]),
        "single_archive": lambda: service.artifact("synthetic", "archive"),
    }
    with pytest.raises(OfficeMissingError):
        operations[operation]()


def test_admission_refuses_nonprivate_pin_directory(tmp_path):
    """Other local users must not be able to replace capacity inodes."""
    from src.config import Settings
    from src.jobs.physical import try_acquire

    directory = tmp_path / ".native-capacity"
    directory.mkdir()
    directory.chmod(0o750)
    with pytest.raises(PermissionError):
        try_acquire(Settings(JOBS_DIR=str(tmp_path)), "generic", "basic", 0)
    assert not list(directory.iterdir())


def test_hardlinked_pin_refusal_drops_the_lock(tmp_path):
    """Refusing an aliased inode must not leave its other name locked or changed."""
    from src.config import Settings
    from src.jobs.physical import try_acquire

    directory = tmp_path / ".native-capacity"
    directory.mkdir(mode=0o700)
    other = tmp_path / "synthetic"
    other.write_bytes(b"unchanged")
    (directory / "office-enhanced-0").hardlink_to(other)
    with pytest.raises(PermissionError):
        try_acquire(Settings(JOBS_DIR=str(tmp_path)), "office", "enhanced", 0)
    with other.open("rb+") as probe:
        fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert probe.read() == b"unchanged"


def test_dirty_global_pdf_pin_denies_claim_and_releases_preceding_pin(tmp_path):
    """An unlocked tombstone still excludes work without leaking the profile pin."""
    from src.config import Settings
    from src.jobs.physical import held, try_acquire

    directory = tmp_path / ".native-capacity"
    directory.mkdir(mode=0o700)
    global_pin = directory / "all-pdf"
    global_pin.write_bytes(b"1")
    settings = Settings(JOBS_DIR=str(tmp_path))
    assert try_acquire(settings, "pdf", "strict", 0) is None
    assert not held(settings, "pdf", "strict", 0)
    assert global_pin.read_bytes() == b"1"


def test_unknown_route_cannot_create_a_pin(tmp_path):
    """A slot outside the fixed family/profile vocabulary cannot reserve capacity."""
    from src.config import Settings
    from src.jobs.physical import try_acquire

    with pytest.raises(ValueError):  # noqa: PT011 - the refusal deliberately has no user-derived message
        try_acquire(Settings(JOBS_DIR=str(tmp_path)), "unknown", "enhanced", 0)
    assert not list((tmp_path / ".native-capacity").iterdir())


def test_empty_handshake_cannot_start_native_work():
    """A protocol byte without SCM_RIGHTS grants no admission."""
    left, right = socket.socketpair()
    with left, right:
        left.sendall(b"G")
        with pytest.raises(ValueError), receive_permits(right):  # noqa: PT011 - safe protocol refusal
            pytest.fail("accepted an empty descriptor set")


def test_nonfile_descriptor_refusal_releases_preceding_permit(tmp_path):
    """A mixed batch is rejected as a unit, closing even its valid file descriptor."""
    permit = tmp_path / "permit"
    left, right = socket.socketpair()
    with left, right:
        with permit.open("wb") as stream:
            send_permits(left, (stream.fileno(), left.fileno()))
        with pytest.raises(ValueError), receive_permits(right):  # noqa: PT011 - safe protocol refusal
            pytest.fail("accepted a socket as a regular-file permit")
        with permit.open("rb+") as probe:
            fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
            assert probe.read() == b""


@pytest.mark.parametrize("condition", ["unknown_file", "bad_value", "hard_link", "directory_link"])
def test_offline_reconcile_refuses_ambiguous_spool_without_clearing_markers(tmp_path, condition):
    """Recovery must validate the entire spool before clearing any known tombstone."""
    from src.native_permit import reconcile_offline

    directory = tmp_path / ".native-capacity"
    directory.mkdir(mode=0o700)
    marker = directory / "office-enhanced-0"
    marker.write_bytes(b"1")
    if condition == "directory_link":
        private = tmp_path / "original"
        directory.rename(private)
        directory.symlink_to(private, target_is_directory=True)
    elif condition == "hard_link":
        (tmp_path / "alias").hardlink_to(marker)
    elif condition == "unknown_file":
        (directory / "unrecognized").touch()
    else:
        (directory / "all-strict").write_bytes(b"invalid")

    with pytest.raises(ValueError):  # noqa: PT011 - safe offline refusal
        reconcile_offline(tmp_path)
    assert marker.read_bytes() == b"1"


def test_offline_reconcile_pdf_pin_without_office_slots_is_idempotent(tmp_path):
    """A standalone PDF tombstone is cleared exactly once; clean is a no-op."""
    from src.native_permit import reconcile_offline

    pdf = tmp_path / ".pdf-processing.lock"
    pdf.write_bytes(b"1")
    assert reconcile_offline(tmp_path) == 1
    assert pdf.read_bytes() == b""
    assert reconcile_offline(tmp_path) == 0


def test_strict_standby_waits_until_current_generation_finishes(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from src.office.runner_daemon import _listener_ownership

    waiting, admitted = Event(), Event()

    def peer() -> None:
        waiting.set()
        with _listener_ownership(tmp_path, standby=True):
            admitted.set()

    with ThreadPoolExecutor(max_workers=1) as executor:
        with _listener_ownership(tmp_path):
            future = executor.submit(peer)
            assert waiting.wait(2)
            assert not admitted.wait(0.05)
        future.result(timeout=2)
        assert admitted.is_set()


def test_legacy_listener_socket_survives_mixed_version_start(tmp_path, monkeypatch):
    from src.office import runner_daemon

    monkeypatch.setattr(runner_daemon, "ROOT", tmp_path)
    endpoint = tmp_path / "once.sock"
    monkeypatch.chdir(tmp_path)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listening:
        listening.bind(endpoint.name)
        inode = endpoint.stat().st_ino
        with runner_daemon._listener_ownership(tmp_path), pytest.raises(BlockingIOError):
            runner_daemon._serve(once=True, capacity_required=True)
        assert endpoint.stat().st_ino == inode
