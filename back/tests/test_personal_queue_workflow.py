"""The personal queue isolates pages, cleanup and retry between owners."""

import pytest
from test_jobs_worker import env  # noqa: F401 - disposable DB and private spool
from test_pdf_drafts import _review_job

from src.errors import ApiError
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.personal_queue import _clear, _page, _retry_restore, _revoke_job
from src.jobs.routing import enqueue


def test_paginated_queue_and_snapshot_cleanup_are_owner_scoped(env) -> None:  # noqa: F811 - pytest fixture
    first = enqueue("mask_text", input_bytes=b"one", owner_sub="test-subject")
    second = enqueue("mask_text", input_bytes=b"two", owner_sub="test-subject")
    other = enqueue("mask_text", input_bytes=b"three", owner_sub="other-subject")
    page = _page("test-subject", "all", None, 1)
    assert page.counts["all"] == 2
    assert len(page.items) == 1
    assert page.next_cursor is not None
    following = _page("test-subject", "all", page.next_cursor, 1)
    assert {page.items[0].id, following.items[0].id} == {first.job_id, second.job_id}
    assert _page("other-subject", "active", None, 20).items[0].id == other.job_id
    with pytest.raises(ApiError, match="очереди"):
        _page("test-subject", "all", "invalid cursor", 20)
    cleared = _clear("test-subject")
    assert cleared.pending == 2
    repo = job_repository()
    assert repo.get(first.job_id).status == "cancelled"
    assert repo.get(second.job_id).status == "cancelled"
    assert repo.get(other.job_id).status == "queued"
    later = enqueue("mask_text", input_bytes=b"later", owner_sub="test-subject")
    assert repo.get(later.job_id).status == "queued"


def test_deleting_pdf_review_revokes_only_owned_descendants(env) -> None:  # noqa: F811 - pytest fixture
    parent = _review_job()
    policy = {
        "pdf_action": "mask_export",
        "pdf_parent": parent,
        "pdf_root": parent,
        "pdf_reversible": True,
        "processing_profile": "basic",
    }
    child = enqueue("apply_pdf", input_bytes=b"child", owner_sub="test-subject", job_policy=policy)
    foreign = enqueue("apply_pdf", input_bytes=b"foreign", owner_sub="other-subject", job_policy=policy)
    assert _page("test-subject", "review", None, 10).items[0].id == parent
    _revoke_job("test-subject", parent)
    repo = job_repository()
    assert repo.get(parent).status == "expired"
    assert repo.get(child.job_id).status == "cancelled"
    assert repo.get(foreign.job_id).status == "queued"


def test_retry_recovery_keeps_owner_and_security_profile(env, monkeypatch) -> None:  # noqa: F811 - pytest fixture
    import src.processing_profiles as profiles

    accepted = enqueue(
        "restore_original",
        input_bytes=b"document",
        keys_bytes=b"keys",
        filename="document.docx",
        owner_sub="test-subject",
        job_policy={"processing_profile": "enhanced"},
        processing_lane="enhanced",
    )
    repo = job_repository()
    claimed = repo.claim_with_owner(lease_seconds=30, concurrency=2, lane="enhanced")
    assert claimed is not None
    assert (
        repo.fail(accepted.job_id, "native_unavailable", retryable=False, max_attempts=1, claim=claimed[1]) == "failed"
    )
    item = _page("test-subject", "error", None, 20).items[0]
    assert item.retryable
    monkeypatch.setattr(profiles, "available", lambda *_args: True)
    retried = _retry_restore("test-subject", accepted.job_id)
    assert retried.job_id != accepted.job_id
    assert repo.get(retried.job_id).processing_policy == {"processing_profile": "enhanced"}
    assert artifact_store().read(retried.job_id, "input") == b"document"
    assert artifact_store().read(retried.job_id, "keys") == b"keys"
    assert repo.claim_with_owner(lease_seconds=30, concurrency=2, lane="shared") is None
    retry_claim = repo.claim_with_owner(lease_seconds=30, concurrency=2, lane="enhanced")
    assert retry_claim is not None
    assert retry_claim[0].id == retried.job_id
    with pytest.raises(ApiError) as denied:
        _retry_restore("other-subject", accepted.job_id)
    assert denied.value.code == "job_not_found"
