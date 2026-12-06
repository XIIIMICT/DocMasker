"""Minimal PostgreSQL store for Telegram first-login approval."""

import uuid
from collections.abc import Generator
from contextlib import contextmanager
from datetime import timedelta
from typing import TYPE_CHECKING, Literal, TypedDict, cast

from sqlalchemy import create_engine, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from src.jobs.schema import auth_accounts

if TYPE_CHECKING:
    from src.config import Settings


class AccessState(TypedDict):
    """Safe access decision returned to the trusted Next.js bridge."""

    status: Literal["pending", "approved", "rejected"]
    request_id: str
    notify: bool


class AuthRepository:
    """Persist approved Telegram IDs without retaining profile names or tokens."""

    def __init__(self, settings: Settings) -> None:
        self._engine: Engine = create_engine(
            settings.sqlalchemy_database_url,
            pool_size=settings.db_pool_size,
            max_overflow=settings.db_max_overflow,
            pool_pre_ping=True,
            connect_args={"connect_timeout": int(settings.db_connect_timeout_seconds)},
        )

    @contextmanager
    def _session(self) -> Generator[Session]:
        session = Session(self._engine, expire_on_commit=False)
        try:
            yield session
        finally:
            session.close()

    def access(self, telegram_id: str) -> AccessState:
        """Return approved/pending/rejected and atomically reserve a notification."""
        request_id = uuid.uuid4()
        with self._session() as session, session.begin():
            now = session.execute(select(func.clock_timestamp())).scalar_one()
            session.execute(
                insert(auth_accounts)
                .values(
                    telegram_id=telegram_id,
                    status="pending",
                    request_id=request_id,
                    created_at=now,
                    updated_at=now,
                    notified_at=now,
                )
                .on_conflict_do_nothing(index_elements=[auth_accounts.c.telegram_id])
            )
            row = (
                session.execute(
                    select(auth_accounts).where(auth_accounts.c.telegram_id == telegram_id).with_for_update()
                )
                .mappings()
                .one()
            )
            status = cast("Literal['pending', 'approved', 'rejected']", row["status"])
            if status == "rejected" and row["updated_at"] < now - timedelta(hours=1):
                request_id = uuid.uuid4()
                session.execute(
                    update(auth_accounts)
                    .where(auth_accounts.c.telegram_id == telegram_id)
                    .values(status="pending", request_id=request_id, updated_at=now, notified_at=now)
                )
                return {"status": "pending", "request_id": str(request_id), "notify": True}
            if status != "pending":
                return {"status": status, "request_id": str(row["request_id"]), "notify": False}

            notify = row["notified_at"] is None or row["notified_at"] < now - timedelta(minutes=10)
            if notify:
                session.execute(
                    update(auth_accounts)
                    .where(auth_accounts.c.telegram_id == telegram_id)
                    .values(notified_at=now, updated_at=now)
                )
            return {"status": "pending", "request_id": str(row["request_id"]), "notify": notify}

    def decide(self, request_id: str, action: str) -> Literal["pending", "approved", "rejected", "missing"]:
        """Apply one admin decision; repeated callback deliveries are idempotent."""
        key = uuid.UUID(request_id)
        target: Literal["approved", "rejected"] = "approved" if action == "approve" else "rejected"
        with self._session() as session, session.begin():
            row = session.execute(
                select(auth_accounts.c.status).where(auth_accounts.c.request_id == key).with_for_update()
            ).first()
            if row is None:
                return "missing"
            if row.status == "pending":
                now = session.execute(select(func.clock_timestamp())).scalar_one()
                session.execute(
                    update(auth_accounts)
                    .where(auth_accounts.c.request_id == key, auth_accounts.c.status == "pending")
                    .values(status=target, updated_at=now)
                )
                return target
            return cast("Literal['pending', 'approved', 'rejected']", row.status)


def normalize_telegram_id(value: str) -> str:
    """Validate a numeric Telegram identifier without converting to a float."""
    normalized = value.strip()
    if not normalized.isascii() or not normalized.isdigit() or not 5 <= len(normalized) <= 20:
        message = "invalid_telegram_id"
        raise ValueError(message)
    return normalized
