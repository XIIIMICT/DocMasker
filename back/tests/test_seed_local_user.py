"""The local seed can be repeated without taking over an existing account."""

import uuid

import pytest

from src.scripts.seed_local_user import SeedError, ensure_user, local_port


class FakeAdmin:
    def __init__(self) -> None:
        self.user = None
        self.password = ""
        self.roles = set()
        self.creations = 0

    def find_user(self, username: str):
        return self.user if self.user and self.user["username"] == username else None

    def create_user(self, username: str) -> str:
        identifier = str(uuid.uuid4())
        self.user = {"id": identifier, "username": username, "attributes": {"docmasker-local-seed": ["true"]}}
        self.password = username
        self.creations += 1
        return identifier

    def reset_password(self, identifier: str, password: str) -> None:
        assert self.user
        assert self.user["id"] == identifier
        self.password = password

    def ensure_role(self, identifier: str) -> None:
        self.roles.add((identifier, "user"))

    def is_managed(self, identifier: str) -> bool:
        return (identifier, "docmasker-local-seed") in self.roles

    def mark_managed(self, identifier: str) -> None:
        self.roles.add((identifier, "docmasker-local-seed"))


def test_local_seed_creates_and_reconciles_one_managed_user() -> None:
    admin = FakeAdmin()
    login = "support@example.test"
    ensure_user(admin, login)
    assert admin.password == login
    assert admin.creations == 1
    assert admin.user
    assert admin.roles == {(admin.user["id"], "user"), (admin.user["id"], "docmasker-local-seed")}
    admin.password = "changed"  # noqa: S105 - synthetic fixture
    ensure_user(admin, login)
    assert admin.password == login
    assert admin.creations == 1


def test_existing_unmanaged_user_is_not_modified() -> None:
    admin = FakeAdmin()
    admin.user = {"id": str(uuid.uuid4()), "username": "support@example.test", "attributes": {}}
    admin.password = "existing"  # noqa: S105 - synthetic fixture
    with pytest.raises(SeedError):
        ensure_user(admin, "support@example.test")
    assert admin.password == "existing"  # noqa: S105 - synthetic fixture
    assert not admin.roles


@pytest.mark.parametrize("value", ["", "-1", "65536", "text", "http://example.test"])
def test_only_valid_local_ports_are_accepted(value: str) -> None:
    with pytest.raises(SeedError):
        local_port(value)
