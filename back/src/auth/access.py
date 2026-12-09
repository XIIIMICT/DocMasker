"""One backend authorization boundary for every document API, independent of UI."""

import hmac
import json
import logging
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime

from fastapi import Request

from src.config import get_settings
from src.errors import ApiError
from src.masking.executor import run_blocking

from .context import principal
from .dependencies import auth_repository

LOGGER = logging.getLogger("docmasker.audit")


def _require_bridge(supplied: str) -> None:
    expected = get_settings().auth_bridge_secret
    if not expected or not hmac.compare_digest(expected.encode(), supplied.encode()):
        code = "authentication_required"
        raise ApiError(code, "Войдите в приложение.", 401)


async def document_access(request: Request) -> AsyncIterator[None]:
    # These endpoints have their own bridge/admin checks and cannot serve documents.
    if request.url.path.startswith("/api/auth/"):
        yield
        return
    actor = None
    token = None
    outcome = "success"
    try:
        _require_bridge(request.headers.get("X-DocMasker-Auth-Bridge", ""))
        actor = await run_blocking(auth_repository().session_principal, request.headers.get("X-DocMasker-Session", ""))
        token = principal.set(actor)
        yield
    except Exception:
        outcome = "denied_or_failed"
        raise
    finally:
        if token is not None:
            principal.reset(token)
        route = request.scope.get("route")
        try:
            object_id = str(uuid.UUID(request.path_params.get("job_id", "")))
        except ValueError, TypeError, AttributeError:
            object_id = None
        LOGGER.info(
            json.dumps(
                {
                    "event": "document_access",
                    "time": datetime.now(UTC).isoformat(),
                    "action": request.method,
                    "route": getattr(route, "path", "/api"),
                    "actor": actor.owner_id if actor else None,
                    "session": actor.session_id if actor else None,
                    "object": object_id,
                    "result": outcome,
                },
                separators=(",", ":"),
            )
        )
