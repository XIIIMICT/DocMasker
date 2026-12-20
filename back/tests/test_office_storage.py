"""Private Office artifact path and size checks."""

from __future__ import annotations

import uuid

import pytest

from src.office.repository import OfficeNotFoundError
from src.office.storage import OfficeStore, digest


def test_office_storage_uses_opaque_ids_and_allowlisted_names(tmp_path) -> None:
    store = OfficeStore(tmp_path)
    identifier = str(uuid.uuid4())
    source = b"synthetic office payload"

    store.write(identifier, "original.docx", source)

    assert store.read(identifier, "original.docx", limit=1024) == source
    assert store.stored_bytes(identifier) == len(source)
    assert digest(source) == digest(bytes(source))
    with pytest.raises(OfficeNotFoundError):
        store.path(identifier, "../../outside.docx")
    with pytest.raises(OfficeNotFoundError):
        store.read(identifier, "original.docx", limit=1)


def test_office_storage_deletes_only_the_target_document(tmp_path) -> None:
    store = OfficeStore(tmp_path)
    first = str(uuid.uuid4())
    second = str(uuid.uuid4())
    store.write(first, "original.xlsx", b"first")
    store.write(second, "original.xlsx", b"second")

    store.delete(first)

    with pytest.raises(OfficeNotFoundError):
        store.read(first, "original.xlsx", limit=1024)
    assert store.read(second, "original.xlsx", limit=1024) == b"second"


def test_late_derived_write_does_not_recreate_deleted_directory(tmp_path) -> None:
    store = OfficeStore(tmp_path)
    identifier = str(uuid.uuid4())
    store.write(identifier, "original.docx", b"original")
    store.delete(identifier)

    with pytest.raises(OfficeNotFoundError):
        store.write(identifier, f"analysis-{'1' * 64}.json", b"derived")
    assert not store.directory(identifier).exists()
