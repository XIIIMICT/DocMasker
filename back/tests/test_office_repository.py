"""Owner-scoped confirmed document metadata tests."""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text

from src.jobs.dependencies import job_repository
from src.office.repository import OfficeConflictError, OfficeNotFoundError, OfficeRepository

pytestmark = pytest.mark.usefixtures("clean_jobs")

OWNER = "test-subject"
OTHER_OWNER = "other-test-subject"
SOURCE_HASH = "1" * 64
DECISIONS_HASH = "2" * 64


def _repository() -> OfficeRepository:
    return OfficeRepository(job_repository().engine)


def test_office_rows_are_scoped_by_owner_and_expiry() -> None:
    repository = _repository()
    row = repository.create(OWNER, "docx", SOURCE_HASH, profile={"attribute_ids": ["email"]})
    identifier = str(row["id"])

    assert repository.get(identifier, OWNER)["source_sha256"] == SOURCE_HASH
    assert repository.recent(OWNER) == [row]
    assert repository.recent(OTHER_OWNER) == []
    with pytest.raises(OfficeNotFoundError):
        repository.get(identifier, OTHER_OWNER)


def test_review_reservation_is_single_use_and_error_codes_are_fixed() -> None:
    repository = _repository()
    row = repository.create(OWNER, "xlsx", SOURCE_HASH)
    identifier = str(row["id"])
    reserved = repository.reserve(identifier, OWNER, 1, "review")
    token = str(reserved["operation_token"])

    assert reserved["state"] == "queued"
    assert repository.mark_failed(identifier, OWNER, token, "unsafe arbitrary detail")
    assert repository.get(identifier, OWNER)["error_code"] == "processing_failed"
    assert not repository.mark_failed(identifier, OWNER, token, "unsafe arbitrary detail")
    with pytest.raises(OfficeConflictError):
        repository.reserve(identifier, OWNER, 1, "confirm")


def test_edit_advances_revision_and_revokes_a_confirmed_result() -> None:
    repository = _repository()
    row = repository.create(OWNER, "docx", SOURCE_HASH)
    identifier = str(row["id"])
    with job_repository().engine.begin() as connection:
        connection.execute(
            text(
                """UPDATE office_reviews SET state='confirmed', normalized_sha256=:normalized,
                analysis_artifact=:artifact, analysis_sha256=:analysis, decisions_sha256=:decisions,
                engine_version=:engine, converter_version=:converter, result_sha256=:result,
                confirmed_revision=1 WHERE id=:id"""
            ),
            {
                "normalized": "3" * 64,
                "artifact": "analysis-opaque.json",
                "analysis": "4" * 64,
                "decisions": DECISIONS_HASH,
                "engine": "ruleset-test",
                "converter": "ooxml-test",
                "result": "5" * 64,
                "id": uuid.UUID(identifier),
            },
        )

    updated = repository.edit(identifier, OWNER, 1, "6" * 64)
    assert updated["revision"] == 2
    assert updated["state"] == "ready"
    assert updated["result_sha256"] is None
    assert updated["confirmed_revision"] is None
    assert updated["revoked_result_sha256"] == "5" * 64
    with pytest.raises(OfficeConflictError):
        repository.download(identifier, OWNER, engine_version="ruleset-test", converter_version="ooxml-test")
    with pytest.raises(OfficeConflictError):
        repository.edit(identifier, OWNER, 1, DECISIONS_HASH)


def test_owner_delete_revokes_token_before_cleanup() -> None:
    repository = _repository()
    row = repository.create(OWNER, "rtf", SOURCE_HASH)
    identifier = str(row["id"])
    reserved = repository.reserve(identifier, OWNER, 1, "review")
    token = str(reserved["operation_token"])

    assert repository.soft_delete(identifier, OWNER) == token
    with pytest.raises(OfficeNotFoundError):
        repository.get(identifier, OWNER)
    with pytest.raises(OfficeNotFoundError):
        repository.soft_delete(identifier, OTHER_OWNER)


def test_stale_reservation_fails_only_when_no_job_was_attached() -> None:
    repository = _repository()
    first = str(repository.create(OWNER, "docx", SOURCE_HASH)["id"])
    first_token = str(repository.reserve(first, OWNER, 1, "review")["operation_token"])
    second = str(repository.create(OWNER, "docx", SOURCE_HASH)["id"])
    second_token = str(repository.reserve(second, OWNER, 1, "review")["operation_token"])
    job = job_repository().create("office_review", max_active=16, ttl_seconds=3600, owner_sub=OWNER)
    assert repository.attach_job(second, OWNER, second_token, job.id, "review")
    with job_repository().engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE office_reviews SET operation_started_at=now() - interval '1 hour' WHERE id IN (:first, :second)"
            ),
            {"first": uuid.UUID(first), "second": uuid.UUID(second)},
        )

    assert repository.expire_unattached(first, OWNER, first_token)
    assert repository.get(first, OWNER)["error_code"] == "queue_unavailable"
    assert not repository.expire_unattached(second, OWNER, second_token)
    assert repository.get(second, OWNER)["state"] == "queued"
