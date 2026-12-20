"""Create the requested support-mail test login in the local Keycloak realm."""

from __future__ import annotations

import contextlib
import json
import logging
import os
import uuid
from pathlib import Path
from typing import Any, Protocol
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from dotenv import dotenv_values

_ROOT = Path(__file__).resolve().parents[3]
_MARKER = "docmasker-local-seed"
LOGGER = logging.getLogger("docmasker.seed.local_user")


class SeedError(ValueError):
    """A fixed, non-sensitive message for a local seed failure."""


class UserAlreadyExistsError(SeedError):
    """A concurrent seed may have created the requested login."""


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args: Any, **_kwargs: Any) -> None:  # noqa: ANN401 - urllib callback
        return None


class Admin(Protocol):
    def find_user(self, username: str) -> dict[str, Any] | None: ...
    def create_user(self, username: str) -> str: ...
    def reset_password(self, identifier: str, password: str) -> None: ...
    def ensure_role(self, identifier: str) -> None: ...
    def is_managed(self, identifier: str) -> bool: ...
    def mark_managed(self, identifier: str) -> None: ...


def local_port(value: str) -> int:
    try:
        port = int(value)
    except ValueError as error:
        msg = "Некорректный локальный порт Keycloak."
        raise SeedError(msg) from error
    if not 1 <= port <= 65535:
        msg = "Некорректный локальный порт Keycloak."
        raise SeedError(msg)
    return port


def validate_username(username: str) -> None:
    if not username or username != username.strip() or len(username) > 255 or any(c in username for c in "\r\n\x00"):
        msg = "Укажите SUPPORT_MAIL в корневом .env."
        raise SeedError(msg)


def ensure_user(admin: Admin, username: str) -> None:
    """Update only accounts created by this seeder and keep the standard realm role."""
    validate_username(username)
    user = admin.find_user(username)
    if user is None:
        try:
            identifier = admin.create_user(username)
        except UserAlreadyExistsError:
            user = admin.find_user(username)
            if user is None:
                msg = "Не удалось создать тестовую учётную запись."
                raise SeedError(msg) from None
        else:
            admin.mark_managed(identifier)
            admin.ensure_role(identifier)
            return
    try:
        identifier = str(uuid.UUID(user["id"]))
    except (ValueError, KeyError, TypeError) as error:
        msg = "Некорректный ответ локального Keycloak."
        raise SeedError(msg) from error
    if not admin.is_managed(identifier):
        msg = "Учётная запись уже существует и не помечена как тестовая. Пароль не изменён."
        raise SeedError(msg)
    admin.reset_password(identifier, username)
    admin.ensure_role(identifier)


class KeycloakAdmin:
    def __init__(self, port: int, username: str, password: str) -> None:
        self.base = f"http://127.0.0.1:{port}"
        self.opener = build_opener(ProxyHandler({}), NoRedirect())
        self.token = ""
        body = urlencode(
            {
                "grant_type": "password",
                "client_id": "admin-cli",
                "username": username,
                "password": password,
            }
        ).encode("utf-8")
        value, _ = self._request(
            "POST", "/realms/master/protocol/openid-connect/token", body, "application/x-www-form-urlencoded"
        )
        if not isinstance(value, dict) or not isinstance(value.get("access_token"), str):
            msg = "Не удалось получить доступ администратора локального Keycloak."
            raise SeedError(msg)
        self.token = value["access_token"]

    def _request(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        content_type: str = "application/json",
    ) -> tuple[Any, dict[str, str]]:
        headers = {"Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = content_type
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        request = Request(self.base + path, data=body, method=method, headers=headers)  # noqa: S310 - fixed loopback host
        try:
            with self.opener.open(request, timeout=15) as response:
                raw = response.read(2 * 1024 * 1024 + 1)
                if len(raw) > 2 * 1024 * 1024:
                    msg = "Ответ локального Keycloak слишком большой."
                    raise SeedError(msg)
                return (json.loads(raw) if raw else None), dict(response.headers)
        except HTTPError as error:
            if error.code == 409:
                msg = "Учётная запись уже существует."
                raise UserAlreadyExistsError(msg) from None
            msg = "Локальный Keycloak отклонил запрос сидирования."
            raise SeedError(msg) from None
        except (URLError, OSError, ValueError) as error:
            if isinstance(error, SeedError):
                raise
            msg = "Локальный Keycloak недоступен или вернул некорректный ответ."
            raise SeedError(msg) from None

    def find_user(self, username: str) -> dict[str, Any] | None:
        # Avoid putting an email address into a URL that a proxy could log.
        first, page_size = 0, 100
        while True:
            users, _ = self._request("GET", f"/admin/realms/docmasker/users?first={first}&max={page_size}")
            if not isinstance(users, list):
                msg = "Некорректный ответ локального Keycloak."
                raise SeedError(msg)
            matches = [user for user in users if isinstance(user, dict) and user.get("username") == username]
            if len(matches) > 1:
                msg = "Найдено несколько совпадающих учётных записей."
                raise SeedError(msg)
            if matches:
                return matches[0]
            if len(users) < page_size:
                return None
            first += page_size

    def create_user(self, username: str) -> str:
        data = {
            "username": username,
            "email": username,
            "enabled": True,
            "emailVerified": True,
            "firstName": "Test",
            "lastName": "User",
            "credentials": [{"type": "password", "value": username, "temporary": False}],
        }
        _, headers = self._request("POST", "/admin/realms/docmasker/users", json.dumps(data).encode("utf-8"))
        try:
            return str(uuid.UUID(headers.get("Location", headers.get("location", "")).rstrip("/").rsplit("/", 1)[-1]))
        except ValueError as error:
            msg = "Некорректный ответ локального Keycloak."
            raise SeedError(msg) from error

    def reset_password(self, identifier: str, password: str) -> None:
        body = json.dumps({"type": "password", "value": password, "temporary": False}).encode("utf-8")
        self._request("PUT", f"/admin/realms/docmasker/users/{identifier}/reset-password", body)

    def _assigned_roles(self, identifier: str) -> list:
        assigned, _ = self._request("GET", f"/admin/realms/docmasker/users/{identifier}/role-mappings/realm")
        if not isinstance(assigned, list):
            msg = "Некорректный ответ локального Keycloak."
            raise SeedError(msg)
        return assigned

    def is_managed(self, identifier: str) -> bool:
        return any(isinstance(role, dict) and role.get("name") == _MARKER for role in self._assigned_roles(identifier))

    def mark_managed(self, identifier: str) -> None:
        first, page_size = 0, 100
        while True:
            roles, _ = self._request("GET", f"/admin/realms/docmasker/roles?first={first}&max={page_size}")
            if not isinstance(roles, list):
                msg = "Некорректный ответ локального Keycloak."
                raise SeedError(msg)
            if any(isinstance(role, dict) and role.get("name") == _MARKER for role in roles):
                break
            if len(roles) < page_size:
                with contextlib.suppress(UserAlreadyExistsError):
                    self._request(
                        "POST",
                        "/admin/realms/docmasker/roles",
                        json.dumps({"name": _MARKER, "description": "Local test account marker"}).encode("utf-8"),
                    )
                break
            first += page_size
        self._assign_role(identifier, _MARKER)

    def ensure_role(self, identifier: str) -> None:
        self._assign_role(identifier, "user")

    def _assign_role(self, identifier: str, role_name: str) -> None:
        assigned = self._assigned_roles(identifier)
        if any(isinstance(role, dict) and role.get("name") == role_name for role in assigned):
            return
        role, _ = self._request("GET", f"/admin/realms/docmasker/roles/{role_name}")
        if not isinstance(role, dict) or role.get("name") != role_name:
            msg = "В локальном Keycloak отсутствует роль пользователя."
            raise SeedError(msg)
        self._request(
            "POST",
            f"/admin/realms/docmasker/users/{identifier}/role-mappings/realm",
            json.dumps([role]).encode("utf-8"),
        )


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    values = dotenv_values(_ROOT / ".env")

    def setting(key: str, default: str = "") -> str:
        return os.environ.get(key) or values.get(key) or default

    try:
        username = setting("SUPPORT_MAIL").strip()
        validate_username(username)
        admin = KeycloakAdmin(
            local_port(setting("KEYCLOAK_PORT", "18080")),
            setting("KEYCLOAK_ADMIN_USERNAME", "admin"),
            setting("KEYCLOAK_ADMIN_PASSWORD", "admin"),
        )
        ensure_user(admin, username)
    except SeedError as error:
        raise SystemExit(str(error)) from None
    LOGGER.info("Тестовая учётная запись локального Keycloak готова.")


if __name__ == "__main__":
    main()
