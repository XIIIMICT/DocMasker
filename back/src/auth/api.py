"""Authenticated session registration endpoint used after OIDC callback."""

from typing import Annotated

from fastapi import APIRouter, Depends, status
from pydantic import BaseModel, ConfigDict

from src.auth.identity import UserIdentity, require_authenticated_user
from src.auth.repository import user_repository
from src.auth.schema import ThemePreference  # noqa: TC001 - Pydantic resolves this request schema at runtime.
from src.errors import ApiError, error_responses
from src.masking.executor import run_blocking

router = APIRouter(prefix="/auth", tags=["authentication"])


class ThemeUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    theme: ThemePreference


class UserProfileResponse(BaseModel):
    theme: ThemePreference


@router.post(
    "/session",
    response_model=UserProfileResponse,
    responses=error_responses(401, 403),
    summary="Create or refresh the authenticated user's profile",
)
async def register_session(
    identity: Annotated[UserIdentity, Depends(require_authenticated_user)],
) -> UserProfileResponse:
    theme = await run_blocking(lambda: user_repository().upsert(identity))
    return UserProfileResponse(theme=theme)


@router.patch(
    "/profile",
    response_model=UserProfileResponse,
    responses=error_responses(401, 403, 422),
    summary="Update the authenticated user's theme preference",
)
async def update_profile(
    payload: ThemeUpdateRequest,
    identity: Annotated[UserIdentity, Depends(require_authenticated_user)],
) -> UserProfileResponse:
    theme = await run_blocking(lambda: user_repository().update_theme(identity.sub, payload.theme))
    if theme is None:
        code = "unauthorized"
        raise ApiError(code, "Войдите в систему, чтобы продолжить.", status.HTTP_401_UNAUTHORIZED)
    return UserProfileResponse(theme=theme)
