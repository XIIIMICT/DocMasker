"""Count actual multipart body bytes before the framework spools Office uploads."""

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from src.errors import ApiError

_LIMITS = {
    "/api/office/documents": 26 * 1024**2,
    "/api/office/batches": 21 * 1024**2,
    "/api/office/restore-original": 66 * 1024**2,
}


class OfficeBodyLimits:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        limit = None
        if scope.get("type") == "http":
            if scope.get("method") == "POST":
                limit = _LIMITS.get(scope.get("path", ""))
            elif scope.get("method") == "PATCH" and scope.get("path", "").startswith("/api/office/documents/"):
                limit = 4 * 1024**2
        consumed = 0

        async def bounded() -> Message:
            nonlocal consumed
            message = await receive()
            consumed += len(message.get("body", b""))
            if limit is not None and consumed > limit:
                code = "file_too_large"
                raise ApiError(code, "Запрос Office превышает допустимый размер.", 413)
            return message

        await self.app(scope, bounded if limit is not None else receive, send)
