"""Private backend endpoints used by the Next.js Telegram auth bridge."""

import hmac
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, status
from pydantic import BaseModel, Field

from src.config import get_settings
from src.errors import ApiError
from src.masking.executor import run_blocking

from .dependencies import auth_repository
from .repository import normalize_telegram_id

router = APIRouter(prefix="/auth", tags=["auth"])
BRIDGE_DENIED = "auth_bridge_denied"
IDENTITY_INVALID = "invalid_identity"
ADMIN_DENIED = "auth_admin_denied"


class AccessRequest(BaseModel):
    telegram_id: str = Field(min_length=5, max_length=20)


class AccessResponse(BaseModel):
    status: Literal["pending", "approved", "rejected"]
    request_id: str
    notify: bool


class DecisionRequest(BaseModel):
    request_id: str
    action: Literal["approve", "reject"]
    admin_id: str = Field(min_length=5, max_length=20)


class DecisionResponse(BaseModel):
    status: Literal["pending", "approved", "rejected", "missing"]


class SessionRequest(BaseModel):
    provider: Literal["telegram", "temporary"]
    subject: str = Field(min_length=1, max_length=128)


class RevokeRequest(BaseModel):
    session_id: str = Field(min_length=36, max_length=36)


def _require_bridge(value: Annotated[str | None, Header(alias="X-DocMasker-Auth-Bridge")] = None) -> None:
    expected = get_settings().auth_bridge_secret
    if not expected or value is None or not hmac.compare_digest(value.encode(), expected.encode()):
        raise ApiError(BRIDGE_DENIED, "Запрос авторизации не разрешён.", status.HTTP_401_UNAUTHORIZED)


@router.post("/sessions", dependencies=[Depends(_require_bridge)])
async def create_session(body: SessionRequest) -> dict:
    return await run_blocking(auth_repository().create_session, body.provider, body.subject)


@router.post("/sessions/revoke", dependencies=[Depends(_require_bridge)])
async def revoke_session(body: RevokeRequest) -> dict:
    await run_blocking(auth_repository().revoke_session, body.session_id)
    return {"revoked": True}


@router.post("/access", response_model=AccessResponse, dependencies=[Depends(_require_bridge)])
async def check_access(body: AccessRequest) -> AccessResponse:
    try:
        telegram_id = normalize_telegram_id(body.telegram_id)
    except ValueError as error:
        raise ApiError(
            IDENTITY_INVALID, "Не удалось проверить аккаунт Telegram.", status.HTTP_422_UNPROCESSABLE_CONTENT
        ) from error
    result = await run_blocking(auth_repository().access, telegram_id)
    return AccessResponse(**result)


@router.post("/decision", response_model=DecisionResponse, dependencies=[Depends(_require_bridge)])
async def apply_decision(body: DecisionRequest) -> DecisionResponse:
    settings = get_settings()
    try:
        admin_id = normalize_telegram_id(body.admin_id)
    except ValueError as error:
        raise ApiError(ADMIN_DENIED, "Решение администратора не подтверждено.", status.HTTP_403_FORBIDDEN) from error
    if not settings.telegram_admin_id or not hmac.compare_digest(admin_id, settings.telegram_admin_id):
        raise ApiError(ADMIN_DENIED, "Решение администратора не подтверждено.", status.HTTP_403_FORBIDDEN)
    result = await run_blocking(auth_repository().decide, body.request_id, body.action)
    return DecisionResponse(status=result)
