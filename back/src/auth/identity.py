"""Verify identity headers signed by the same-origin Next.js proxy."""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from hmac import compare_digest, new
from urllib.parse import unquote

from fastapi import Request, status

from src.config import get_settings
from src.errors import ApiError

CLAIM_HEADERS = (
    "X-DocMasker-User-Email",
    "X-DocMasker-User-Name",
    "X-DocMasker-User-Sub",
    "X-DocMasker-User-Issuer",
    "X-DocMasker-Preferred-Username",
    "X-DocMasker-Given-Name",
    "X-DocMasker-Family-Name",
    "X-DocMasker-Email-Verified",
)


@dataclass(frozen=True, slots=True)
class UserIdentity:
    email: str
    name: str
    sub: str
    issuer: str
    preferred_username: str
    given_name: str | None
    family_name: str | None
    email_verified: bool


class InvalidIdentityError(ValueError):
    """An identity signature is absent, stale or invalid."""


def verify_signed_identity(headers: Mapping[str, str]) -> UserIdentity:
    """Validate the HMAC, timestamp and required profile fields."""
    lookup = {name.casefold(): value for name, value in headers.items()}
    values = [unquote(lookup.get(name.casefold(), "")) for name in CLAIM_HEADERS]
    timestamp = lookup.get("x-docmasker-identity-timestamp", "")
    signature = lookup.get("x-docmasker-identity-signature", "")
    if not timestamp.isdecimal() or len(timestamp) > 12 or len(signature) != 64:
        raise InvalidIdentityError
    now = datetime.now(UTC).timestamp()
    signed_at = int(timestamp)
    if abs(now - signed_at) > get_settings().auth_identity_ttl_seconds:
        raise InvalidIdentityError
    payload = "\n".join([timestamp, *values]).encode("utf-8")
    expected = new(get_settings().auth_secret.encode("utf-8"), payload, sha256).hexdigest()
    if not compare_digest(expected, signature):
        raise InvalidIdentityError
    email, name, sub, issuer, preferred, given, family, verified = values
    if not email or email != email.strip().lower() or "@" not in email or not sub or not issuer or not preferred:
        raise InvalidIdentityError
    if verified not in {"", "true", "false"}:
        raise InvalidIdentityError
    return UserIdentity(
        email=email,
        name=name or preferred,
        sub=sub,
        issuer=issuer,
        preferred_username=preferred,
        given_name=given or None,
        family_name=family or None,
        email_verified=verified == "true",
    )


async def require_authenticated_user(request: Request) -> UserIdentity:
    """Require a signed proxy identity and validate Origin on writes."""
    try:
        identity = verify_signed_identity(request.headers)
    except InvalidIdentityError, ValueError, UnicodeError:
        code = "unauthorized"
        detail = "Войдите в систему, чтобы продолжить."
        raise ApiError(code, detail, status.HTTP_401_UNAUTHORIZED) from None
    if (
        request.method in {"POST", "PUT", "PATCH", "DELETE"}
        and request.headers.get("origin") != get_settings().auth_app_origin
    ):
        code = "origin_forbidden"
        detail = "Источник запроса не разрешён."
        raise ApiError(code, detail, status.HTTP_403_FORBIDDEN)
    request.state.identity = identity
    return identity
