"""Queue deletion retains owner scope and reports delayed cleanup."""

import json
from types import SimpleNamespace
from typing import Never

import pytest

from src.jobs.repository import JobNotFoundError
from src.office import queue


def test_pdf_removes_rotation_and_export_family_only(monkeypatch):
    jobs = [SimpleNamespace(id=key) for key in ("root", "rotation", "export", "unrelated")]
    options = {"root": {}, "rotation": {"rotation_root": "root"}, "export": {"job_id": "rotation"}, "unrelated": {}}
    calls = []
    repository = SimpleNamespace(
        get=lambda _identifier: SimpleNamespace(kind="review_pdf"),
        retained_documents=lambda owner, _kinds: jobs if owner == "owner-a" else [],
    )
    monkeypatch.setattr(queue.service, "actor", lambda: "owner-a")
    monkeypatch.setattr(queue, "job_repository", lambda: repository)
    monkeypatch.setattr(
        queue,
        "artifact_store",
        lambda: SimpleNamespace(read=lambda identifier, _suffix: json.dumps(options[identifier]).encode()),
    )
    monkeypatch.setattr(
        queue,
        "_delete_document",
        lambda identifier, owner: calls.append((identifier, owner)) or identifier == "rotation",
    )
    assert queue.delete_pdf("root") == {"deletion_pending": True}
    assert set(calls) == {("root", "owner-a"), ("rotation", "owner-a"), ("export", "owner-a")}


def test_pdf_does_not_remove_other_owners_job(monkeypatch):
    def unavailable(identifier) -> Never:
        raise JobNotFoundError(identifier)

    monkeypatch.setattr(queue.service, "actor", lambda: "owner-b")
    monkeypatch.setattr(queue, "job_repository", lambda: SimpleNamespace(get=unavailable))
    with pytest.raises(JobNotFoundError):
        queue.delete_pdf("root")


def test_clear_uses_full_snapshot_and_reports_partial_outcomes(monkeypatch):
    from contextlib import nullcontext

    calls = []
    connection = SimpleNamespace(
        execute=lambda _query: SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: ["batch"]))
    )
    repository = SimpleNamespace(
        recent=lambda owner, **kwargs: (
            [{"id": str(index)} for index in range(201)] if owner == "owner-a" and kwargs["limit"] is None else []
        ),
        engine=SimpleNamespace(connect=lambda: nullcontext(connection)),
    )
    monkeypatch.setattr(queue.service, "actor", lambda: "owner-a")
    monkeypatch.setattr(queue, "office_repository", lambda: repository)
    monkeypatch.setattr(
        queue,
        "job_repository",
        lambda: SimpleNamespace(retained_documents=lambda _owner, _kinds: [SimpleNamespace(id="pdf")]),
    )
    monkeypatch.setattr(queue.batches, "delete", lambda _identifier: {"deletion_pending": True})

    def remove(identifier) -> dict[str, bool]:
        calls.append(identifier)
        if identifier == "7":
            raise OSError
        return {"deletion_pending": False}

    monkeypatch.setattr(queue.service, "delete", remove)
    monkeypatch.setattr(queue, "_delete_document", lambda _identifier, _owner: True)
    assert queue.clear() == {"deleted": 200, "pending": 2, "failed": 1}
    assert len(calls) == 201


@pytest.mark.parametrize("kind", ["office_review", "office_batch"])
def test_office_publication_does_not_invert_file_and_owner_locks(tmp_path, monkeypatch, kind):
    from concurrent.futures import ThreadPoolExecutor
    from contextvars import copy_context
    from threading import Event, Lock

    from src.auth.context import Principal, principal
    from src.jobs import admission
    from src.jobs.storage import ArtifactStore

    monkeypatch.setattr(admission, "artifact_store", lambda: ArtifactStore(tmp_path))
    file_lock = Lock()
    office_locked, clearing, published = Event(), Event(), Event()

    @admission.pdf_admission
    def publish(_kind) -> None:
        published.set()

    @admission.owner_serialized
    def remove() -> bool:
        clearing.set()
        acquired = file_lock.acquire(timeout=2)
        if acquired:
            file_lock.release()
        return acquired

    def produce() -> None:
        with file_lock:
            office_locked.set()
            assert clearing.wait(5)
            publish(kind)

    token = principal.set(Principal("lock-order-owner", "lock-order-session", "operator"))
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            producer = pool.submit(copy_context().run, produce)
            assert office_locked.wait(5)
            consumer = pool.submit(copy_context().run, remove)
            assert consumer.result(timeout=5)
            producer.result(timeout=5)
        assert published.is_set()
    finally:
        principal.reset(token)
