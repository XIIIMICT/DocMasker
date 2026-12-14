"""Real PostgreSQL ownership, revision and fenced-publication regressions."""

import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import pytest
from sqlalchemy import create_engine, func, insert, select, update

from src.jobs.schema import jobs, office_reviews
from src.office.repository import OfficeConflictError, OfficeMissingError, OfficeRepository

OWNER = "a" * 64
OTHER = "b" * 64


@pytest.fixture
def repository(pg_url, migrated_database, clean_jobs):
    engine = create_engine(pg_url)
    with engine.begin() as conn:
        conn.execute(office_reviews.delete())
    yield OfficeRepository(engine)
    with engine.begin() as conn:
        conn.execute(office_reviews.delete())
    engine.dispose()


def job(repository, kind, status="succeeded"):
    identifier = uuid.uuid4()
    with repository.engine.begin() as conn:
        now = conn.execute(select(func.clock_timestamp())).scalar_one()
        conn.execute(
            insert(jobs).values(
                id=identifier,
                owner_id=OWNER,
                kind=kind,
                status=status,
                phase="completed",
                progress=100,
                created_at=now,
                updated_at=now,
                result_expires_at=now + timedelta(days=1),
                result_artifact=str(uuid.uuid4()),
            )
        )
    return str(identifier)


def ready(repository, kind="docx"):
    row = repository.create(OWNER, kind, "c" * 64)
    identifier = str(row["id"])
    reserved = repository.reserve(identifier, OWNER, 1, "review")
    token = str(reserved["operation_token"])
    assert repository.attach_job(identifier, OWNER, token, job(repository, "office_review"), "review")
    assert repository.reviewed(
        identifier, OWNER, token, normalized="c" * 64, decisions="d" * 64, engine="engine-1", converter="docx-safe-v1"
    )
    return identifier


def confirmed(repository):
    identifier = ready(repository)
    row = repository.reserve(identifier, OWNER, 1, "confirm")
    token = str(row["operation_token"])
    assert repository.attach_job(identifier, OWNER, token, job(repository, "office_confirm"), "confirm")
    assert repository.confirmed(
        identifier, OWNER, token, 1, decisions="d" * 64, result="e" * 64, engine="engine-1", converter="docx-safe-v1"
    )
    return identifier, token


def test_download_requires_confirmation_and_current_engine(repository):
    identifier = ready(repository)
    with pytest.raises(OfficeConflictError):
        repository.download(identifier, OWNER, engine="engine-1")
    other, _token = confirmed(repository)
    assert repository.download(other, OWNER, engine="engine-1")["confirmed_revision"] == 1
    with pytest.raises(OfficeConflictError):
        repository.download(other, OWNER, engine="engine-2")


def test_retry_failed_xlsx_confirmation_keeps_review_and_decisions(repository):
    identifier = ready(repository, "xlsx")
    current = repository.reserve(identifier, OWNER, 1, "confirm")
    token = str(current["operation_token"])
    assert repository.attach_job(identifier, OWNER, token, job(repository, "office_confirm"), "confirm")
    repository.failed(identifier, OWNER, token, "accepted_value_remains")
    with pytest.raises(OfficeConflictError):
        repository.download(identifier, OWNER, engine="engine-1")
    retried = repository.reserve(identifier, OWNER, 1, "retry")
    assert retried["operation"] == "confirm"
    assert retried["decisions_sha256"] == "d" * 64
    assert retried["normalized_sha256"] == "c" * 64
    assert retried["state"] == "queued"
    assert retried["operation_token"] != current["operation_token"]


def test_edit_revokes_confirmation_and_stale_worker_cannot_republish(repository):
    identifier, old_token = confirmed(repository)
    edited = repository.edit(identifier, OWNER, 1, "f" * 64)
    assert edited["revision"] == 2
    assert edited["confirmed_revision"] is None
    with pytest.raises(OfficeConflictError):
        repository.download(identifier, OWNER, engine="engine-1")
    assert not repository.confirmed(
        identifier,
        OWNER,
        old_token,
        1,
        decisions="d" * 64,
        result="e" * 64,
        engine="engine-1",
        converter="docx-safe-v1",
    )
    with pytest.raises(OfficeConflictError):
        repository.edit(identifier, OWNER, 1, "d" * 64)


def test_foreign_identifier_is_inaccessible_for_every_action(repository):
    identifier, _token = confirmed(repository)
    for action in [
        lambda: repository.get(identifier, OTHER),
        lambda: repository.download(identifier, OTHER, engine="engine-1"),
        lambda: repository.edit(identifier, OTHER, 1, "f" * 64),
        lambda: repository.delete(identifier, OTHER),
        lambda: repository.reserve(identifier, OTHER, 1, "confirm"),
    ]:
        with pytest.raises(OfficeMissingError):
            action()
    assert repository.download(identifier, OWNER, engine="engine-1")


def test_expiry_is_absolute_and_delete_revokes_before_file_cleanup(repository):
    identifier, _token = confirmed(repository)
    first = repository.get(identifier, OWNER)
    assert first["expires_at"] - first["created_at"] == timedelta(hours=2)
    assert repository.get(identifier, OWNER)["expires_at"] == first["expires_at"]
    repository.delete(identifier, OWNER)
    with pytest.raises(OfficeMissingError):
        repository.download(identifier, OWNER, engine="engine-1")
    other = ready(repository)
    with repository.engine.begin() as conn:
        conn.execute(
            update(office_reviews)
            .where(office_reviews.c.id == uuid.UUID(other))
            .values(expires_at=func.clock_timestamp() - timedelta(seconds=1))
        )
    with pytest.raises(OfficeMissingError):
        repository.get(other, OWNER)


def test_running_job_cannot_publish_confirmation(repository):
    identifier = ready(repository)
    row = repository.reserve(identifier, OWNER, 1, "confirm")
    token = str(row["operation_token"])
    repository.attach_job(identifier, OWNER, token, job(repository, "office_confirm", "running"), "confirm")
    assert not repository.confirmed(
        identifier, OWNER, token, 1, decisions="d" * 64, result="e" * 64, engine="engine-1", converter="docx-safe-v1"
    )
    with pytest.raises(OfficeConflictError):
        repository.download(identifier, OWNER, engine="engine-1")


def test_two_tabs_reserve_one_confirmation(repository):
    identifier = ready(repository)

    def reserve() -> bool:
        try:
            repository.reserve(identifier, OWNER, 1, "confirm")
        except OfficeConflictError:
            return False
        return True

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(lambda _value: reserve(), range(2))) == [False, True]
