"""Minimal PostgreSQL store for Telegram first-login approval."""

import hashlib
import hmac
import uuid
from collections.abc import Generator
from contextlib import contextmanager
from datetime import timedelta
from typing import TYPE_CHECKING, Literal, TypedDict, cast

from sqlalchemy import create_engine, delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from src.errors import ApiError
from src.jobs.schema import auth_accounts, auth_sessions

from .context import Principal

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
        self._settings = settings
        self._engine: Engine = create_engine(
            settings.sqlalchemy_database_url,
            pool_size=settings.db_pool_size,
            max_overflow=settings.db_max_overflow,
            pool_pre_ping=True,
            connect_args={"connect_timeout": int(settings.db_connect_timeout_seconds)},
        )

    def dispose(self) -> None:
        self._engine.dispose()

    @contextmanager
    def _session(self) -> Generator[Session]:
        session = Session(self._engine, expire_on_commit=False)
        try:
            yield session
        finally:
            session.close()

    def create_session(self, provider: str, subject: str) -> dict:
        """Issue an opaque, revocable session; roles never come from the client."""
        settings = self._settings
        if provider not in {"telegram", "temporary"} or provider != settings.auth_access_mode:
            msg = "authentication_required"
            raise ApiError(msg, "Вход в этом режиме недоступен.", 401)
        if not settings.auth_bridge_secret or not subject or len(subject) > 128:
            msg = "authentication_required"
            raise ApiError(msg, "Не удалось подтвердить сессию.", 401)
        try:
            account = normalize_telegram_id(subject) if provider == "telegram" else None
        except ValueError:
            msg = "authentication_required"
            raise ApiError(msg, "Не удалось подтвердить сессию.", 401) from None
        owner = hmac.new(
            settings.auth_bridge_secret.encode(), f"{provider}:{subject}".encode(), hashlib.sha256
        ).hexdigest()
        with self._session() as session, session.begin():
            session.execute(select(func.pg_advisory_xact_lock(72418502)))
            now = session.execute(select(func.clock_timestamp())).scalar_one()
            session.execute(delete(auth_sessions).where(auth_sessions.c.expires_at <= now - timedelta(days=1)))
            count = session.execute(
                select(func.count())
                .select_from(auth_sessions)
                .where(auth_sessions.c.created_at > now - timedelta(minutes=1))
            ).scalar_one()
            if count >= settings.auth_session_create_per_minute:
                msg = "login_rate_limited"
                raise ApiError(msg, "Слишком много попыток входа. Повторите через минуту.", 429)
            if (
                account
                and session.execute(
                    select(auth_accounts.c.status).where(auth_accounts.c.telegram_id == account)
                ).scalar_one_or_none()
                != "approved"
            ):
                msg = "authentication_required"
                raise ApiError(msg, "Доступ к приложению не подтверждён.", 401)
            identifier = uuid.uuid4()
            role = "admin" if account and account == settings.telegram_admin_id else "operator"
            expires = now + timedelta(hours=8)
            session.execute(
                auth_sessions.insert().values(
                    id=identifier,
                    owner_id=owner,
                    provider=provider,
                    account_id=account,
                    role=role,
                    created_at=now,
                    expires_at=expires,
                )
            )
            return {"session_id": str(identifier), "expires_at": int(expires.timestamp())}

    def session_principal(self, identifier: str) -> Principal:
        try:
            key = uuid.UUID(identifier)
        except ValueError, TypeError, AttributeError:
            msg = "authentication_required"
            raise ApiError(msg, "Сессия недоступна. Войдите заново.", 401) from None
        with self._session() as session:
            now = session.execute(select(func.clock_timestamp())).scalar_one()
            row = (
                session.execute(
                    select(auth_sessions).where(
                        auth_sessions.c.id == key,
                        auth_sessions.c.revoked_at.is_(None),
                        auth_sessions.c.expires_at > now,
                    )
                )
                .mappings()
                .one_or_none()
            )
            if not row or row["provider"] != self._settings.auth_access_mode:
                msg = "authentication_required"
                raise ApiError(msg, "Сессия истекла или отозвана. Войдите заново.", 401)
            if (
                row["account_id"]
                and session.execute(
                    select(auth_accounts.c.status).where(auth_accounts.c.telegram_id == row["account_id"])
                ).scalar_one_or_none()
                != "approved"
            ):
                msg = "authentication_required"
                raise ApiError(msg, "Доступ к приложению отозван.", 401)
            role = (
                "admin" if row["account_id"] and row["account_id"] == self._settings.telegram_admin_id else "operator"
            )
            return Principal(row["owner_id"], str(row["id"]), role)

    def revoke_session(self, identifier: str) -> None:
        try:
            key = uuid.UUID(identifier)
        except ValueError, TypeError:
            return
        with self._session() as session, session.begin():
            session.execute(
                update(auth_sessions).where(auth_sessions.c.id == key).values(revoked_at=func.clock_timestamp())
            )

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
