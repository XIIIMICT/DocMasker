"""PostgreSQL authority for immutable source/decision/version confirmations."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import exists, func, insert, select, update

from src.config import MAX_RETENTION_SECONDS
from src.jobs.schema import jobs
from src.jobs.schema import office_reviews as reviews

if TYPE_CHECKING:
    from sqlalchemy.engine import Engine
    from sqlalchemy.sql.elements import ColumnElement

TTL_SECONDS = MAX_RETENTION_SECONDS


class OfficeMissingError(ValueError):
    def __init__(self) -> None:
        super().__init__("Документ недоступен или срок хранения истёк.")


class OfficeConflictError(ValueError):
    def __init__(self) -> None:
        super().__init__("Документ изменён в другой вкладке. Обновите состояние проверки.")


class OfficeRepository:
    def __init__(self, engine: Engine) -> None:
        self.engine = engine

    @staticmethod
    def identity(identifier: str) -> uuid.UUID:
        try:
            value = uuid.UUID(identifier)
            if str(value) != identifier or value.version != 4:
                raise OfficeMissingError
        except ValueError, TypeError, AttributeError:
            raise OfficeMissingError from None
        return value

    def _where(self, identifier: str, owner: str) -> tuple[ColumnElement[bool], ...]:
        return (
            reviews.c.id == self.identity(identifier),
            reviews.c.owner_id == owner,
            reviews.c.deleted_at.is_(None),
            reviews.c.expires_at > func.clock_timestamp(),
        )

    def create(
        self,
        owner: str,
        kind: str,
        source_sha256: str,
        *,
        identifier: str | None = None,
        deadline: datetime | None = None,
    ) -> dict[str, Any]:
        with self.engine.begin() as conn:
            now = conn.execute(select(func.clock_timestamp())).scalar_one()
            row = (
                conn.execute(
                    insert(reviews)
                    .values(
                        id=self.identity(identifier) if identifier else uuid.uuid4(),
                        owner_id=owner,
                        kind=kind,
                        source_sha256=source_sha256,
                        state="found",
                        revision=1,
                        created_at=now,
                        expires_at=min(now + timedelta(seconds=TTL_SECONDS), deadline)
                        if deadline
                        else now + timedelta(seconds=TTL_SECONDS),
                    )
                    .returning(reviews)
                )
                .mappings()
                .one()
            )
            return dict(row)

    def recent(self, owner: str, *, limit: int | None = 100) -> list[dict[str, Any]]:
        with self.engine.connect() as conn:
            return [
                dict(row)
                for row in conn.execute(
                    select(reviews)
                    .where(
                        reviews.c.owner_id == owner,
                        reviews.c.deleted_at.is_(None),
                        reviews.c.expires_at > func.clock_timestamp(),
                    )
                    .order_by(reviews.c.created_at.desc())
                    .limit(limit)
                ).mappings()
            ]

    def sweep_rows(self) -> list[dict[str, Any]]:
        with self.engine.connect() as conn:
            return [
                dict(row)
                for row in conn.execute(
                    select(reviews, (reviews.c.expires_at <= func.clock_timestamp()).label("expired"))
                ).mappings()
            ]

    def get(self, identifier: str, owner: str) -> dict[str, Any]:
        with self.engine.connect() as conn:
            row = conn.execute(select(reviews).where(*self._where(identifier, owner))).mappings().one_or_none()
            if row is None:
                raise OfficeMissingError
            return dict(row)

    def reserve(self, identifier: str, owner: str, revision: int, operation: str) -> dict[str, Any]:
        if operation not in {"review", "confirm", "retry"}:
            raise OfficeConflictError
        with self.engine.begin() as conn:
            row = (
                conn.execute(select(reviews).where(*self._where(identifier, owner)).with_for_update())
                .mappings()
                .one_or_none()
            )
            if row is None:
                raise OfficeMissingError
            review_states = {"found", "error", "cancelled"}
            retry_confirmation = (
                row["kind"] in {"xlsx", "xlsm"}
                and row["state"] == "error"
                and row["error_code"] == "accepted_value_remains"
                and row["confirm_job_id"] is not None
            )
            if operation == "retry":
                if row["state"] not in review_states:
                    raise OfficeConflictError
                operation = "confirm" if retry_confirmation else "review"
            allowed = review_states if operation == "review" else {"ready"}
            if operation == "confirm" and retry_confirmation:
                allowed.add("error")
            if row["revision"] != revision or row["state"] not in allowed:
                raise OfficeConflictError
            if operation == "confirm" and not all(
                row[key] for key in ("decisions_sha256", "normalized_sha256", "engine_version", "converter_version")
            ):
                raise OfficeConflictError
            values = {
                "operation_token": uuid.uuid4(),
                "state": "queued",
                "error_code": None,
                "result_sha256": None,
                "confirmed_revision": None,
                f"{operation}_job_id": None,
            }
            if operation == "review":
                values |= {
                    "normalized_sha256": None,
                    "decisions_sha256": None,
                    "engine_version": None,
                    "converter_version": None,
                    "confirm_job_id": None,
                }
            return dict(
                conn.execute(update(reviews).where(reviews.c.id == row["id"]).values(**values).returning(reviews))
                .mappings()
                .one(),
                operation=operation,
            )

    def attach_job(self, identifier: str, owner: str, token: str, job_id: str, operation: str) -> bool:
        if operation not in {"review", "confirm"}:
            raise OfficeConflictError
        with self.engine.begin() as conn:
            return bool(
                conn.execute(
                    update(reviews)
                    .where(*self._where(identifier, owner), reviews.c.operation_token == self.identity(token))
                    .values(**{f"{operation}_job_id": self.identity(job_id)})
                ).rowcount
            )

    def reviewed(
        self,
        identifier: str,
        owner: str,
        token: str,
        *,
        normalized: str,
        decisions: str,
        engine: str,
        converter: str,
        kind: str | None = None,
    ) -> bool:
        with self.engine.begin() as conn:
            return bool(
                conn.execute(
                    update(reviews)
                    .where(
                        *self._where(identifier, owner),
                        reviews.c.operation_token == self.identity(token),
                        reviews.c.state.in_(("queued", "processing", "read")),
                        exists(
                            select(jobs.c.id).where(
                                jobs.c.id == reviews.c.review_job_id,
                                jobs.c.owner_id == owner,
                                jobs.c.status == "succeeded",
                            )
                        ),
                    )
                    .values(
                        **({"kind": kind} if kind else {}),
                        state="ready",
                        normalized_sha256=normalized,
                        decisions_sha256=decisions,
                        engine_version=engine,
                        converter_version=converter,
                        operation_token=None,
                    )
                ).rowcount
            )

    def edit(self, identifier: str, owner: str, revision: int, decisions_sha256: str) -> dict[str, Any]:
        """Revoke every prior result durably before returning edit success."""
        with self.engine.begin() as conn:
            row = (
                conn.execute(select(reviews).where(*self._where(identifier, owner)).with_for_update())
                .mappings()
                .one_or_none()
            )
            if row is None:
                raise OfficeMissingError
            if row["revision"] != revision or not row["normalized_sha256"]:
                raise OfficeConflictError
            result = (
                conn.execute(
                    update(reviews)
                    .where(reviews.c.id == row["id"])
                    .values(
                        revision=revision + 1,
                        decisions_sha256=decisions_sha256,
                        state="ready",
                        confirmed_revision=None,
                        result_sha256=None,
                        operation_token=None,
                        confirm_job_id=None,
                    )
                    .returning(reviews)
                )
                .mappings()
                .one()
            )
            return dict(result)

    def confirmed(
        self,
        identifier: str,
        owner: str,
        token: str,
        revision: int,
        *,
        decisions: str,
        result: str,
        engine: str,
        converter: str,
    ) -> bool:
        """Only a current fenced job's verified artifact may become downloadable."""
        with self.engine.begin() as conn:
            return bool(
                conn.execute(
                    update(reviews)
                    .where(
                        *self._where(identifier, owner),
                        reviews.c.operation_token == self.identity(token),
                        reviews.c.revision == revision,
                        reviews.c.decisions_sha256 == decisions,
                        reviews.c.engine_version == engine,
                        reviews.c.converter_version == converter,
                        reviews.c.state.in_(("queued", "processing")),
                        exists(
                            select(jobs.c.id).where(
                                jobs.c.id == reviews.c.confirm_job_id,
                                jobs.c.owner_id == owner,
                                jobs.c.status == "succeeded",
                            )
                        ),
                    )
                    .values(state="confirmed", confirmed_revision=revision, result_sha256=result, operation_token=None)
                ).rowcount
            )

    def download(self, identifier: str, owner: str, *, engine: str) -> dict[str, Any]:
        row = self.get(identifier, owner)
        if (
            row["state"] != "confirmed"
            or row["confirmed_revision"] != row["revision"]
            or row["engine_version"] != engine
            or not row["result_sha256"]
        ):
            raise OfficeConflictError
        return row

    def failed(self, identifier: str, owner: str, token: str, code: str) -> None:
        with self.engine.begin() as conn:
            conn.execute(
                update(reviews)
                .where(*self._where(identifier, owner), reviews.c.operation_token == self.identity(token))
                .values(state="error", error_code=code, operation_token=None)
            )

    def delete(self, identifier: str, owner: str) -> dict[str, Any]:
        """Revoke HTTP access before requesting job cancellation and file removal."""
        with self.engine.begin() as conn:
            row = (
                conn.execute(
                    update(reviews)
                    .where(*self._where(identifier, owner))
                    .values(
                        deleted_at=func.clock_timestamp(),
                        state="cancelled",
                        operation_token=None,
                        confirmed_revision=None,
                        result_sha256=None,
                    )
                    .returning(reviews)
                )
                .mappings()
                .one_or_none()
            )
            if row is None:
                raise OfficeMissingError
            return dict(row)
