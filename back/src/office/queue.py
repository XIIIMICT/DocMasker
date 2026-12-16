"""Owner-scoped queue removal, independent of list pagination."""

import json
from collections.abc import Callable

from sqlalchemy import func, select

from src.jobs.admission import owner_serialized
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.documents import _delete_document
from src.jobs.repository import JobNotFoundError
from src.jobs.schema import office_batches
from src.office import batches, service
from src.office.dependencies import office_repository
from src.office.repository import OfficeConflictError, OfficeMissingError


@owner_serialized
def clear() -> dict[str, int]:
    """Snapshot only this owner's entries and retain truthful partial outcomes."""
    owner = service.actor()
    repo = office_repository()
    documents = [str(row["id"]) for row in repo.recent(owner, limit=None)]
    with repo.engine.connect() as connection:
        packages = (
            connection.execute(
                select(office_batches.c.id).where(
                    office_batches.c.owner_id == owner,
                    office_batches.c.deleted_at.is_(None),
                    office_batches.c.expires_at > func.clock_timestamp(),
                )
            )
            .scalars()
            .all()
        )
    scans = job_repository().retained_documents(owner, ("review_pdf", "apply_pdf"))
    result = {"deleted": 0, "pending": 0, "failed": 0}

    def remove(operation: Callable[[], bool]) -> None:
        try:
            pending = operation()
        except OfficeMissingError, JobNotFoundError:
            result["deleted"] += 1
        except OfficeConflictError, OSError:
            result["failed"] += 1
        else:
            result["pending" if pending else "deleted"] += 1

    for identifier in packages:
        remove(lambda identifier=identifier: batches.delete(str(identifier))["deletion_pending"])
    for identifier in documents:
        remove(lambda identifier=identifier: service.delete(identifier)["deletion_pending"])
    for job in scans:
        remove(lambda identifier=job.id: _delete_document(identifier, owner))
    return result


@owner_serialized
def delete_pdf(identifier: str) -> dict[str, bool]:
    """Revoke a PDF review and every retained derivative owned by this actor."""
    owner = service.actor()
    repository = job_repository()
    target = repository.get(identifier)
    if target.kind != "review_pdf":
        raise JobNotFoundError(identifier)
    retained = repository.retained_documents(owner, ("review_pdf", "apply_pdf"))
    options = {job.id: json.loads(artifact_store().read(job.id, "keys")) for job in retained}
    root = options.get(identifier, {}).get("rotation_root") or identifier
    family = {root, identifier}
    while True:
        children = {
            key
            for key, value in options.items()
            if value.get("rotation_root") in family or value.get("job_id") in family
        }
        if children <= family:
            break
        family |= children
    pending = False
    for key in [root, *sorted(family - {root})]:
        try:
            pending |= _delete_document(key, owner)
        except JobNotFoundError:
            continue
    return {"deletion_pending": pending}
