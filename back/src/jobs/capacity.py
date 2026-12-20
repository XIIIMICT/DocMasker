"""Admission shared by the durable queue and synchronous document operations."""

import fcntl
import os
import time
import uuid
from collections.abc import Generator, Mapping
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any

from sqlalchemy import delete, func, select, update
from sqlalchemy.engine import RowMapping
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from src.config import Settings
from src.errors import ApiError
from src.jobs.physical import PhysicalGuard, current_guard, held, try_acquire
from src.jobs.schema import jobs, office_reviews
from src.jobs.schema import processing_reservations as reservations
from src.processing_profiles import load

if TYPE_CHECKING:
    from src.jobs.repository import JobRepository

STRICT_STARTUP_SECONDS = 10
ADMISSION_LOCK = 72418503
PDF_KINDS = ("review_pdf", "review_pdf_docx", "apply_pdf", "restore_pdf")
OFFICE_KINDS = ("office_review", "office_confirm", "restore_original", "office_batch")


def occupied(session: Session, settings: Settings) -> list[RowMapping]:
    """Retire reservations only after the independent physical pin is released."""
    rows = session.execute(select(reservations)).mappings().all()
    active = []
    for row in rows:
        if held(settings, row.family, row.profile, row.slot):
            active.append(row)
        else:
            session.execute(delete(reservations).where(reservations.c.token == row.token))
    return active


def untracked_work(session: Session) -> bool:
    """Fail closed around running rows from before activation or a lost pin."""
    tracked = (
        select(reservations.c.token)
        .where(reservations.c.job_id == jobs.c.id, reservations.c.job_lease_token == jobs.c.lease_token)
        .exists()
    )
    return bool(
        session.scalar(select(jobs.c.id).where(jobs.c.status.in_(("running", "cancelling")), ~tracked).limit(1))
    )


def _format_matches(family: str, group: str, limit: str) -> bool:
    if limit == "generic":
        return family == "generic"
    # Missing format metadata must not bypass any specific format budget.
    return group == limit or group in {"office", "generic"}


def _endpoint(settings: Settings, family: str, profile: str, slot: int) -> str | None:
    if family == "pdf":
        return {
            "enhanced": settings.enhanced_pdf_socket,
            "strict": settings.strict_pdf_socket,
            "basic": settings.basic_pdf_socket,
        }.get(profile)
    if profile == "enhanced":
        return settings.enhanced_runner_socket if slot == 0 else settings.enhanced_runner_socket_2
    if profile == "basic":
        return settings.office_runner_socket if slot == 0 else settings.basic_runner_socket_2
    return {"strict": settings.strict_runner_socket}.get(profile)


def available(settings: Settings, family: str, profile: str, slot: int) -> bool:
    if family == "generic" or profile == "legacy":
        return True
    value = _endpoint(settings, family, profile, slot)
    if not value:
        return False
    path = Path(value)
    try:
        if not path.is_socket():
            return False
        # Distinct container mount paths may still alias the same Docker volume.
        for other_profile in ("basic", "enhanced", "strict"):
            for other_family in ("office", "pdf"):
                for index in range(2 if other_profile in {"basic", "enhanced"} and other_family == "office" else 1):
                    if (other_profile, other_family, index) == (profile, family, slot):
                        continue
                    other = _endpoint(settings, other_family, other_profile, index)
                    if other and Path(other).parent.exists() and path.parent.samefile(Path(other).parent):
                        return False
        fd = os.open(path.parent / ".runner-alive", os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW)
        try:
            fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        finally:
            os.close(fd)
    except OSError:
        return False
    return False


@dataclass(frozen=True, slots=True)
class Demand:
    family: str
    profile: str
    format_group: str
    job_id: uuid.UUID | None = None

    @property
    def lane(self) -> str:
        return "enhanced" if self.profile == "enhanced" else "shared"

    @property
    def cpu_millis(self) -> int:
        return 1500 if self.profile == "enhanced" else 2000

    memory_mb = 1536


def fits(settings: Settings, rows: list[RowMapping | Demand], demand: Demand) -> bool:
    family, profile, lane = demand.family, demand.profile, demand.lane
    format_group, job_id = demand.format_group, demand.job_id
    lane_limit = settings.parallel_enhanced_lane_limit if lane == "enhanced" else settings.parallel_shared_limit
    profile_limit = {
        "basic": settings.parallel_basic_profile_limit,
        "enhanced": settings.parallel_enhanced_profile_limit,
    }.get(profile, 1)
    return not (
        len(rows) >= settings.parallel_total_limit
        or (profile == "legacy" and rows)
        or any(row.profile == "legacy" or (job_id is not None and row.job_id == job_id) for row in rows)
        or sum(row.lane == lane for row in rows) >= lane_limit
        or sum(row.profile == profile for row in rows) >= profile_limit
        or (family == "pdf" and any(row.family == "pdf" for row in rows))
        or (family != "generic" and sum(row.family != "generic" for row in rows) >= settings.parallel_native_limit)
        or demand.cpu_millis + sum(row.cpu_millis for row in rows) > settings.parallel_cpu_millis
        or demand.memory_mb + sum(row.memory_mb for row in rows) > settings.parallel_memory_mb
        or any(
            _format_matches(family, format_group, key)
            and sum(_format_matches(row.family, row.format_group, key) for row in rows) >= limit
            for key, limit in settings.parallel_format_limits.items()
        )
    )


def _format_group(session: Session, candidate: Mapping[str, Any], family: str) -> str:
    kind = candidate["kind"]
    if kind == "office_batch":
        return "zip"
    if kind in {"office_review", "office_confirm"}:
        link = office_reviews.c.review_job_id if kind == "office_review" else office_reviews.c.confirm_job_id
        return session.scalar(select(office_reviews.c.kind).where(link == candidate["id"]).limit(1)) or "office"
    if family == "generic":
        if kind in {"mask_text", "unmask_text"}:
            return "txt"
        if kind in {"mask_file", "unmask_file", "review_docx", "apply_review"}:
            return "docx"
        if kind == "review_xlsx":
            return "xlsx"
    return family


def _reset_blocked_timers(session: Session, settings: Settings, rows: list[RowMapping | Demand]) -> None:
    # A full lane can skip claiming entirely. Clear readiness timers at admission
    # so that time spent waiting for occupied resources cannot expire a strict job.
    pending = session.execute(
        select(jobs.c.id, jobs.c.kind).where(jobs.c.native_wait_started_at.is_not(None), jobs.c.status == "queued")
    ).mappings()
    for row in pending:
        family = "pdf" if row.kind in PDF_KINDS else "office"
        if not fits(settings, rows, Demand(family, "strict", _format_group(session, row, family), row.id)):
            session.execute(update(jobs).where(jobs.c.id == row.id).values(native_wait_started_at=None))


class EndpointMissingError(Exception):
    """No healthy native endpoint is present for an otherwise admissible direct call."""


def reserve(
    session: Session,
    settings: Settings,
    rows: list[RowMapping],
    family: str,
    profile: str,
    format_group: str,
    job_lease_token: uuid.UUID | None = None,
    job_id: uuid.UUID | None = None,
    now: datetime | None = None,
    wait_since: datetime | None = None,
) -> PhysicalGuard | None:
    demand = Demand(family, profile, format_group, job_id)
    if not fits(settings, [*rows], demand):
        if wait_since is not None:
            session.execute(update(jobs).where(jobs.c.id == job_id).values(native_wait_started_at=None))
        return None
    physically_busy = False
    slots = 2 if profile in {"basic", "enhanced"} and family == "office" else 1
    for slot in range(slots):
        guard = try_acquire(settings, family, profile, slot)
        if guard is not None:
            try:
                if not available(settings, family, profile, slot):
                    if profile == "strict" and job_id is not None and now is not None:
                        change = update(jobs).where(jobs.c.id == job_id, jobs.c.status == "queued")
                        if wait_since is None:
                            session.execute(change.values(native_wait_started_at=now))
                        elif now >= wait_since + timedelta(seconds=STRICT_STARTUP_SECONDS):
                            session.execute(
                                change.values(
                                    status="failed", error_code="native_unavailable", finished_at=now, updated_at=now
                                )
                            )
                    guard.close()
                    continue
                _reset_blocked_timers(session, settings, [*rows, demand])
                guard.reservation_token = uuid.uuid4()
                session.execute(
                    reservations.insert().values(
                        token=guard.reservation_token,
                        job_lease_token=job_lease_token,
                        job_id=job_id,
                        family=family,
                        lane=demand.lane,
                        profile=profile,
                        format_group=format_group,
                        slot=slot,
                        cpu_millis=demand.cpu_millis,
                        memory_mb=demand.memory_mb,
                    )
                )
            except BaseException:
                guard.close()
                raise
            return guard
        physically_busy = True
    if physically_busy and wait_since is not None:
        session.execute(update(jobs).where(jobs.c.id == job_id).values(native_wait_started_at=None))
    if not physically_busy and job_id is None:
        raise EndpointMissingError
    return None


def reserve_job(
    session: Session,
    settings: Settings,
    rows: list[RowMapping],
    candidate: Mapping[str, Any],
    token: uuid.UUID,
    now: datetime,
) -> PhysicalGuard | None:
    kind = candidate["kind"]
    family = "pdf" if kind in PDF_KINDS else "office" if kind in OFFICE_KINDS else "generic"
    snapshot = candidate["processing_policy"]
    if snapshot is None:
        profile = "legacy" if family != "generic" else "basic"
        if candidate["processing_lane"] != "shared":
            return None
    else:
        try:
            policy = load(snapshot)
        except TypeError, ValueError, AttributeError:
            return None
        if policy.lane != candidate["processing_lane"]:
            return None
        profile = policy.profile
    group = _format_group(session, candidate, family)
    return reserve(
        session,
        settings,
        rows,
        family,
        profile,
        group,
        token,
        candidate["id"],
        now,
        candidate["native_wait_started_at"],
    )


def release(repo: JobRepository, settings: Settings, guard: PhysicalGuard) -> None:
    guard.close()
    # A surviving native supervisor, or an unavailable DB, leaves the entry for
    # the next claimant. A delayed closer cannot delete its successor's row.
    with suppress(SQLAlchemyError, OSError), repo._session() as session, session.begin():  # noqa: SLF001
        session.execute(select(func.pg_advisory_xact_lock(ADMISSION_LOCK)))
        if not held(settings, guard.family, guard.profile, guard.slot):
            session.execute(delete(reservations).where(reservations.c.token == guard.reservation_token))


@contextmanager
def direct_reservation(
    repo: JobRepository, settings: Settings, family: str, profile: str, *, format_group: str | None = None
) -> Generator[PhysicalGuard]:
    deadline = time.monotonic() + STRICT_STARTUP_SECONDS
    with ExitStack() as cleanup:
        while True:
            try:
                with repo._session() as session, session.begin():  # noqa: SLF001 - shared admission transaction
                    session.execute(select(func.pg_advisory_xact_lock(ADMISSION_LOCK)))
                    rows = occupied(session, settings)
                    guard = (
                        None
                        if untracked_work(session)
                        else reserve(session, settings, rows, family, profile, format_group or family)
                    )
                    if guard is None:
                        raise ApiError("processing_busy", "Обработчики заняты. Повторите позже.", 429)
                    cleanup.callback(guard.close)
            except SQLAlchemyError:
                raise ApiError(
                    "dependency_unavailable", "Хранилище заданий недоступно. Повторите позже.", 503
                ) from None
            except EndpointMissingError:
                remaining = deadline - time.monotonic()
                if profile != "strict" or not _endpoint(settings, family, profile, 0) or remaining <= 0:
                    raise ApiError("profile_unavailable", "Обработчик выбранного профиля ИБ недоступен.", 503) from None
                time.sleep(min(remaining, 0.1))
                continue
            break
        cleanup.pop_all()
        cleanup.callback(release, repo, settings, guard)
        with guard.activate():
            yield guard


@contextmanager
def native_operation(
    settings: Settings, family: str, profile: str, *, format_group: str | None = None
) -> Generator[PhysicalGuard | None]:
    if not settings.parallel_processing_enabled:
        yield None
        return
    guard = current_guard.get()
    if guard is not None:
        if (
            not guard.descriptors
            or guard.family != family
            or not (guard.profile == profile or (guard.profile == "legacy" and profile in {"basic", "strict"}))
        ):
            raise ApiError("profile_unavailable", "Обработчик выбранного профиля ИБ недоступен.", 503)
        yield guard
        return
    from src.jobs.dependencies import job_repository

    with direct_reservation(job_repository(), settings, family, profile, format_group=format_group) as direct:
        yield direct
