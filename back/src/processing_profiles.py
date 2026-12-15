"""Versioned server policy for an admitted document operation."""

from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Literal

from src.errors import ApiError

if TYPE_CHECKING:
    from src.config import Settings

Profile = Literal["basic", "enhanced", "strict"]
Lane = Literal["shared", "enhanced"]
POLICY_VERSION = 1


class ProfileUnavailableError(ValueError):
    """The selected processing boundary has no configured route."""


@dataclass(frozen=True, slots=True)
class ProcessingPolicy:
    profile: Profile

    @property
    def lane(self) -> Lane:
        return "enhanced" if self.profile == "enhanced" else "shared"

    @property
    def single_use(self) -> bool:
        return self.profile == "strict"

    def serialize(self) -> dict[str, str | int]:
        return {"profile": self.profile, "policy_version": POLICY_VERSION}

    def socket(self, kind: str, settings: Settings) -> Path:
        if self.profile == "basic":
            value = settings.basic_pdf_socket if kind == "pdf" else settings.office_runner_socket
        elif self.profile == "enhanced":
            value = settings.enhanced_pdf_socket if kind == "pdf" else settings.enhanced_runner_socket
        else:
            value = settings.strict_pdf_socket if kind == "pdf" else settings.strict_runner_socket
        if not value:
            raise ProfileUnavailableError
        return Path(value)


def load(snapshot: dict) -> ProcessingPolicy:
    if type(snapshot.get("policy_version")) is not int or snapshot["policy_version"] != POLICY_VERSION:
        message = "invalid_processing_policy"
        raise ValueError(message)
    profile = snapshot.get("profile")
    if profile not in ("basic", "enhanced", "strict"):
        message = "invalid_processing_profile"
        raise ValueError(message)
    return ProcessingPolicy(profile)


def bind(profile: Profile, kind: str, settings: Settings) -> ProcessingPolicy:
    policy = ProcessingPolicy(profile)
    try:
        policy.socket(kind, settings)
    except ProfileUnavailableError:
        code = "profile_unavailable"
        raise ApiError(code, "Обработчик выбранного профиля ИБ недоступен.", 503) from None
    return policy
