"""Server-established document authority, propagated through bounded executors."""

from contextvars import ContextVar
from dataclasses import dataclass
from typing import Literal


@dataclass(frozen=True)
class Principal:
    owner_id: str
    session_id: str
    role: Literal["operator", "admin"]


principal: ContextVar[Principal | None] = ContextVar("document_principal", default=None)


def owner_id() -> str | None:
    value = principal.get()
    return value.owner_id if value else None
