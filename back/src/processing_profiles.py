"""Immutable routing and download requirements for a processing profile."""

from dataclasses import dataclass
from typing import Literal, cast

from src.config import Settings, get_settings
from src.errors import ApiError

Profile = Literal["basic", "enhanced", "strict"]


@dataclass(frozen=True, slots=True)
class ProcessingPolicy:
    profile: Profile

    @property
    def lane(self) -> Literal["shared", "enhanced"]:
        return "enhanced" if self.profile == "enhanced" else "shared"

    def socket(self, kind: Literal["office", "pdf"], settings: Settings | None = None) -> str:
        config = settings or get_settings()
        return {
            ("basic", "office"): config.basic_office_socket,
            ("enhanced", "office"): config.enhanced_office_socket,
            ("strict", "office"): config.strict_office_socket,
            ("basic", "pdf"): config.basic_pdf_socket,
            ("enhanced", "pdf"): config.enhanced_pdf_socket,
            ("strict", "pdf"): config.strict_pdf_socket,
        }[(self.profile, kind)]


def load(value: object) -> ProcessingPolicy:
    if value not in ("basic", "enhanced", "strict"):
        msg = "invalid_processing_profile"
        raise ValueError(msg)
    return ProcessingPolicy(cast("Profile", value))


def available(profile: Profile, kind: Literal["office", "pdf"]) -> bool:
    policy = load(profile)
    path = policy.socket(kind)
    if not path:
        return False
    if kind == "pdf":
        from src.pdf_ocr.client import available as pdf_available  # noqa: PLC0415

        return bool(pdf_available(path))
    from src.office.engine_client import available as office_available  # noqa: PLC0415

    return office_available(path)


def require(profile: Profile, kind: Literal["office", "pdf"]) -> ProcessingPolicy:
    if not available(profile, kind):
        msg = "profile_unavailable"
        raise ApiError(msg, "Обработчик выбранного профиля защиты недоступен.", 503)
    return load(profile)
