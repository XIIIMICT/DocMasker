"""Owner-scoped, bounded view over user jobs and Office review sessions."""

import base64
import binascii
import uuid
from contextlib import suppress
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal, NoReturn

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel
from sqlalchemy import and_, case, false, func, literal, or_, select, union_all, update
from sqlalchemy.exc import OperationalError

from src.auth.identity import UserIdentity, require_authenticated_user
from src.config import get_settings
from src.errors import ApiError, error_responses
from src.jobs.api import ALLOWED_JOB_KINDS
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.schema import jobs
from src.jobs.storage import ArtifactError
from src.masking.executor import run_blocking
from src.office import service
from src.office.dependencies import office_store
from src.office.repository import OfficeConflictError, OfficeNotFoundError
from src.office.schema import office_reviews

Category = Literal["all", "active", "review", "done", "error", "cancelled"]
router = APIRouter(prefix="/queue", tags=["queue"])


class QueueItem(BaseModel):
    id: str
    type: Literal["office", "job"]
    kind: str
    name: str | None
    state: str
    category: str
    phase: str | None
    progress: int
    error_detail: str | None
    created_at: datetime
    expires_at: datetime | None
    has_result: bool
    retryable: bool


class QueuePage(BaseModel):
    items: list[QueueItem]
    counts: dict[str, int]
    next_cursor: str | None


class ClearResult(BaseModel):
    deleted: int
    pending: int
    failed: int


def _invalid_cursor() -> NoReturn:
    raise ApiError("invalid_cursor", "Не удалось открыть страницу очереди.", 422)


def _cursor(value: str | None) -> tuple[datetime, uuid.UUID] | None:
    if not value:
        return None
    if len(value) > 200:
        _invalid_cursor()
    try:
        data = base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True).decode("ascii")
        instant, identifier = data.split("|", 1)
        created = datetime.fromisoformat(instant)
        key = uuid.UUID(identifier)
    except ValueError, UnicodeError, binascii.Error:
        _invalid_cursor()
    if created.tzinfo is None or str(key) != identifier:
        _invalid_cursor()
    return created, key


def _next_cursor(created: datetime, identifier: uuid.UUID) -> str:
    data = f"{created.isoformat()}|{identifier}".encode("ascii")
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _entries(owner: str) -> Any:  # noqa: ANN401 - SQLAlchemy selectable
    office_category = case(
        (office_reviews.c.state.in_(("found", "queued", "processing", "read")), "active"),
        (office_reviews.c.state == "ready", "review"),
        (office_reviews.c.state == "confirmed", "done"),
        (office_reviews.c.state == "error", "error"),
        else_="cancelled",
    )
    job_category = case(
        (jobs.c.status.in_(("staging", "queued", "running", "cancelling")), "active"),
        (jobs.c.status == "succeeded", "done"),
        (jobs.c.status.in_(("failed", "expired")), "error"),
        else_="cancelled",
    )
    operation = jobs.alias("office_operation")
    office = (
        select(
            office_reviews.c.id.label("id"),
            literal("office").label("type"),
            office_reviews.c.kind.label("kind"),
            office_reviews.c.state.label("state"),
            office_category.label("category"),
            operation.c.phase.label("phase"),
            func.coalesce(operation.c.progress, 0).label("progress"),
            func.coalesce(office_reviews.c.error_code, operation.c.error_code).label("error_code"),
            office_reviews.c.created_at.label("created_at"),
            office_reviews.c.expires_at.label("expires_at"),
            (office_reviews.c.state == "confirmed").label("has_result"),
            and_(office_reviews.c.state == "error", office_reviews.c.normalized_sha256.is_(None)).label("retryable"),
            operation.c.status.label("operation_status"),
        )
        .select_from(
            office_reviews.outerjoin(
                operation,
                and_(
                    operation.c.id == func.coalesce(office_reviews.c.confirm_job_id, office_reviews.c.review_job_id),
                    operation.c.owner_sub == owner,
                ),
            )
        )
        .where(
            office_reviews.c.owner_sub == owner,
            office_reviews.c.deleted_at.is_(None),
            office_reviews.c.expires_at > func.clock_timestamp(),
            office_reviews.c.kind.in_(("docx", "rtf", "xlsx", "xlsm")),
        )
    )
    generic = select(
        jobs.c.id.label("id"),
        literal("job").label("type"),
        jobs.c.kind.label("kind"),
        jobs.c.status.label("state"),
        job_category.label("category"),
        jobs.c.phase.label("phase"),
        jobs.c.progress.label("progress"),
        jobs.c.error_code.label("error_code"),
        jobs.c.created_at.label("created_at"),
        func.coalesce(jobs.c.result_expires_at, jobs.c.queue_expires_at, jobs.c.expires_at).label("expires_at"),
        and_(jobs.c.status == "succeeded", jobs.c.result_artifact.is_not(None)).label("has_result"),
        false().label("retryable"),
        jobs.c.status.label("operation_status"),
    ).where(
        jobs.c.owner_sub == owner,
        jobs.c.kind.in_(ALLOWED_JOB_KINDS),
        or_(jobs.c.error_code.is_(None), jobs.c.error_code != "queue_cleared"),
        or_(jobs.c.result_expires_at.is_(None), jobs.c.result_expires_at > func.clock_timestamp()),
    )
    return union_all(office, generic).subquery("personal_queue")


def _page(owner: str, category: Category, cursor: str | None, limit: int) -> QueuePage:
    before = _cursor(cursor)
    table = _entries(owner)
    query = select(table)
    if category != "all":
        query = query.where(table.c.category == category)
    if before:
        created, identifier = before
        query = query.where(
            or_(table.c.created_at < created, and_(table.c.created_at == created, table.c.id < identifier))
        )
    query = query.order_by(table.c.created_at.desc(), table.c.id.desc()).limit(limit + 1)
    engine = job_repository().engine
    with engine.connect() as connection:
        completed = (
            connection.execute(
                select(table.c.id)
                .where(
                    table.c.type == "office",
                    table.c.category == "active",
                    table.c.operation_status.in_(("succeeded", "failed", "cancelled", "expired")),
                )
                .order_by(table.c.created_at, table.c.id)
                .limit(50)
            )
            .scalars()
            .all()
        )
    # Reconcile a bounded set independently of the current filter and page.
    for identifier in completed:
        with suppress(OfficeConflictError, OfficeNotFoundError):
            service.reconcile(owner, str(identifier))
    with engine.connect() as connection:
        rows = list(connection.execute(query).mappings())
        grouped = connection.execute(select(table.c.category, func.count()).group_by(table.c.category)).all()
    counts = dict.fromkeys(("active", "review", "done", "error", "cancelled"), 0)
    counts.update({str(name): int(count) for name, count in grouped})
    counts["all"] = sum(counts.values())
    has_more = len(rows) > limit
    page = rows[:limit]
    items = [
        QueueItem(
            id=str(row["id"]),
            type=row["type"],
            kind=row["kind"],
            name=_name(row),
            state=row["state"],
            category=row["category"],
            phase=row["phase"],
            progress=row["progress"],
            error_detail=service.error_detail(row["error_code"]) if row["category"] == "error" else None,
            created_at=row["created_at"],
            expires_at=row["expires_at"],
            has_result=row["has_result"],
            retryable=row["retryable"],
        )
        for row in page
    ]
    next_cursor = _next_cursor(page[-1]["created_at"], page[-1]["id"]) if page and has_more else None
    return QueuePage(items=items, counts=counts, next_cursor=next_cursor)


def _name(row: Any) -> str | None:  # noqa: ANN401 - SQLAlchemy row mapping
    identifier = str(row["id"])
    try:
        if row["type"] == "office":
            content = office_store().read(identifier, "name.txt", limit=2048)
        elif row["kind"].endswith("_file") and 0 < artifact_store().size(identifier, "name") <= 2048:
            content = artifact_store().read(identifier, "name")
        else:
            return None
        return service.display_name(content.decode("utf-8")) or None
    except ArtifactError, OfficeNotFoundError, UnicodeError, OSError:
        return None


@router.get("", response_model=QueuePage, responses=error_responses(422))
async def list_queue(
    identity: Annotated[UserIdentity, Depends(require_authenticated_user)],
    category: Category = "all",
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> QueuePage:
    return await run_blocking(_page, identity.sub, category, cursor, limit)


def _clear(owner: str) -> ClearResult:
    """Revoke one database snapshot; workers remove its files in bounded pages."""
    engine = job_repository().engine
    try:
        with engine.connect().execution_options(isolation_level="REPEATABLE READ") as connection, connection.begin():
            now = connection.execute(select(func.clock_timestamp())).scalar_one()
            reviews = connection.execute(
                update(office_reviews)
                .where(
                    office_reviews.c.owner_sub == owner,
                    office_reviews.c.deleted_at.is_(None),
                    office_reviews.c.expires_at > now,
                    office_reviews.c.kind.in_(("docx", "rtf", "xlsx", "xlsm")),
                )
                .values(state="cancelled", operation_token=None, operation_started_at=None, deleted_at=now)
            )
            staging_deadline = now + timedelta(seconds=max(get_settings().staging_lease_seconds * 2, 120.0))
            active = ("staging", "queued", "running", "cancelling")
            results = connection.execute(
                update(jobs)
                .where(
                    jobs.c.owner_sub == owner,
                    jobs.c.kind.in_(ALLOWED_JOB_KINDS),
                    or_(jobs.c.error_code.is_(None), jobs.c.error_code != "queue_cleared"),
                    or_(jobs.c.result_expires_at.is_(None), jobs.c.result_expires_at > now),
                )
                .values(
                    status=case(
                        (jobs.c.status == "staging", "failed"),
                        (jobs.c.status == "queued", "cancelled"),
                        (jobs.c.status.in_(("running", "cancelling")), "cancelling"),
                        else_="expired",
                    ),
                    phase=case((jobs.c.status.in_(("staging", "queued")), "cancelled"), else_=jobs.c.phase),
                    error_code=case((jobs.c.status == "staging", "queue_cleared"), else_=jobs.c.error_code),
                    cancel_requested_at=case((jobs.c.status.in_(active), now), else_=jobs.c.cancel_requested_at),
                    finished_at=case((jobs.c.status.in_(("staging", "queued")), now), else_=jobs.c.finished_at),
                    result_expires_at=case((jobs.c.status == "staging", staging_deadline), else_=now),
                    expires_at=case((jobs.c.status == "staging", staging_deadline), else_=now),
                    updated_at=now,
                )
            )
            pending = reviews.rowcount + results.rowcount
    except OperationalError as error:
        if getattr(error.orig, "sqlstate", None) == "40001":
            raise ApiError("queue_changed", "Очередь изменилась. Обновите её и повторите очистку.", 409) from error
        raise
    # Revocation is synchronous. File removal and running-job cancellation are pending.
    return ClearResult(deleted=0, pending=pending, failed=0)


@router.delete("", response_model=ClearResult, responses=error_responses(409))
async def clear_queue(identity: Annotated[UserIdentity, Depends(require_authenticated_user)]) -> ClearResult:
    return await run_blocking(_clear, identity.sub)


def _revoke_job(owner: str, identifier: str) -> None:
    try:
        key = uuid.UUID(identifier)
    except ValueError:
        raise ApiError("job_not_found", "Задание не найдено.", 404) from None
    with job_repository().engine.begin() as connection:
        now = func.clock_timestamp()
        row = connection.execute(
            update(jobs)
            .where(
                jobs.c.id == key,
                jobs.c.owner_sub == owner,
                jobs.c.kind.in_(ALLOWED_JOB_KINDS),
                jobs.c.status.in_(("succeeded", "failed", "cancelled", "expired")),
            )
            .values(status="expired", result_expires_at=now, expires_at=now, updated_at=now)
            .returning(jobs.c.id)
        ).first()
    if row is None:
        raise ApiError("job_not_found", "Задание не найдено или ещё выполняется.", 404)


@router.delete("/jobs/{identifier}", status_code=202, responses=error_responses(404, 422))
async def remove_job(
    identifier: str, identity: Annotated[UserIdentity, Depends(require_authenticated_user)]
) -> Response:
    await run_blocking(_revoke_job, identity.sub, identifier)
    return Response(status_code=status.HTTP_202_ACCEPTED)
