"""Private PDF draft revisions are fenced by owner, source and job lifetime."""

import io
import json
import zipfile

import pytest
from test_jobs_worker import env, worker  # noqa: F401 - shared isolated DB/spool fixtures

from src.errors import ApiError
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.personal_queue import _revoke_job
from src.pdf_ocr import drafts


def _review_job(owner: str = "test-subject") -> str:
    repo, store = job_repository(), artifact_store()
    staged, created = repo.create_staging(
        "review_pdf",
        max_active=10,
        max_attempts=1,
        cache_key="synthetic",
        owner_sub=owner,
        processing_policy={
            "pdf_action": "mask_analyze",
            "pdf_parent": None,
            "pdf_root": None,
            "pdf_reversible": False,
            "processing_profile": "basic",
        },
    )
    assert created
    store.write(staged.id, "input", b"synthetic")
    repo.publish_staging(staged.id, input_artifact="input", keys_artifact=None, ttl_seconds=300)
    claimed = repo.claim_with_owner(lease_seconds=30, concurrency=2)
    assert claimed
    assert claimed[0].id == staged.id
    review = {
        "analysis_id": "analysis",
        "source_sha256": "source",
        "pages": [{"page": 1, "raster_sha256": "pixels", "candidates": []}],
    }
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        archive.writestr("review.json", json.dumps(review))
    result = store.write_result(staged.id, claimed[1].lease_token, data.getvalue())
    repo.succeed(staged.id, result, ttl_seconds=300, claim=claimed[1])
    return staged.id


def _draft() -> dict:
    return {
        "analysis_id": "analysis",
        "source_sha256": "source",
        "checked": {"1": True},
        "decisions": [],
        "pages": [{"page": 1, "raster_sha256": "pixels", "blocks": []}],
        "reversible": False,
    }


def test_draft_revision_conflict_owner_and_cleanup(env, worker) -> None:  # noqa: F811 - pytest fixtures
    identifier = _review_job()
    assert drafts.get("test-subject", identifier) == {"revision": 0, "draft": None}
    assert drafts.save("test-subject", identifier, 0, _draft())["revision"] == 1
    assert drafts.get("test-subject", identifier)["draft"] == _draft()
    with pytest.raises(ApiError) as conflict:
        drafts.save("test-subject", identifier, 0, _draft())
    assert conflict.value.code == "pdf_draft_conflict"
    with pytest.raises(ApiError) as missing:
        drafts.get("other-subject", identifier)
    assert missing.value.code == "job_not_found"
    altered = _draft()
    altered["source_sha256"] = "different"
    with pytest.raises(ApiError) as stale:
        drafts.save("test-subject", identifier, 1, altered)
    assert stale.value.code == "pdf_stale_review"
    altered = _draft()
    altered["checked"]["1"] = False
    assert drafts.save("test-subject", identifier, 1, altered)["revision"] == 2
    _revoke_job("test-subject", identifier)
    worker.sweep()
    assert not list(artifact_store().root.glob(f"{identifier}.pdfdraft.*"))


def test_corrupt_and_malformed_drafts_are_never_returned(env) -> None:  # noqa: F811 - pytest fixture
    identifier = _review_job()
    invalid = _draft()
    invalid["checked"]["2"] = True
    with pytest.raises(ApiError) as malformed:
        drafts.save("test-subject", identifier, 0, invalid)
    assert malformed.value.code == "pdf_invalid_draft"
    drafts.save("test-subject", identifier, 0, _draft())
    [stored] = list(artifact_store().root.glob(f"{identifier}.pdfdraft.*"))
    stored.write_bytes(b"corrupt")
    with pytest.raises(ApiError) as corrupt:
        drafts.get("test-subject", identifier)
    assert corrupt.value.code == "pdf_draft_unavailable"
