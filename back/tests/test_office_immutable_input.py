"""Creating a private review preserves its original and its independent job input."""

import errno
import hashlib
import os
import stat
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from src.jobs import routing
from src.jobs.repository import JobRepository
from src.jobs.storage import ArtifactStore
from src.office.storage import OfficeStore


def test_verified_link_survives_cleanup_and_source_replacement(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    office, jobs = OfficeStore(tmp_path), ArtifactStore(tmp_path)
    document, first, second = [str(uuid.uuid4()) for _ in range(3)]
    source = b"synthetic private source"
    office.write(document, "original", source)
    original = office.path(document, "original")
    synced = []
    original_fsync = os.fsync

    def record_fsync(fd: int) -> None:
        synced.append(os.fstat(fd).st_mode)
        original_fsync(fd)

    monkeypatch.setattr(os, "fsync", record_fsync)
    for identifier in (first, second):
        jobs.write_office_input(identifier, original, source, hashlib.sha256(source).hexdigest())
        assert original.samefile(jobs.path_for(identifier, "input"))
    assert len(synced) == 2
    assert all(stat.S_ISDIR(mode) for mode in synced)
    jobs.delete(first)
    assert original.read_bytes() == source
    office.write(document, "original", b"replacement")
    office.delete(document)
    assert jobs.read(second, "input") == source


@pytest.mark.parametrize("problem", ["missing", "changed", "symlink", "unsupported"])
def test_private_input_falls_back_to_verified_bytes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, problem: str
) -> None:
    office, jobs = OfficeStore(tmp_path), ArtifactStore(tmp_path)
    document, identifier = str(uuid.uuid4()), str(uuid.uuid4())
    data = b"verified bytes"
    office.write(document, "original", data)
    path = office.path(document, "original")
    if problem == "missing":
        path.unlink()
    elif problem == "changed":
        office.write(document, "original", b"wrong content!")
    elif problem == "symlink":
        target = path.with_name("target")
        path.rename(target)
        path.symlink_to(target)
    else:

        def unsupported(*args: object, **kwargs: object) -> None:
            raise OSError(errno.EXDEV, "different filesystem")

        monkeypatch.setattr(os, "link", unsupported)
    jobs.write_office_input(identifier, path, data, hashlib.sha256(data).hexdigest())
    result = jobs.path_for(identifier, "input")
    assert result.read_bytes() == data
    assert not result.is_symlink()
    if path.exists():
        assert not path.samefile(result)


@pytest.mark.parametrize("failure", ["directory_sync", "database_publish"])
def test_initial_review_abort_keeps_original(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failure: str) -> None:
    office, store = OfficeStore(tmp_path), ArtifactStore(tmp_path)
    document, identifier = str(uuid.uuid4()), str(uuid.uuid4())
    source = b"owner can still read this synthetic original"
    office.write(document, "original", source)
    path = office.path(document, "original")
    repository = Mock(spec=JobRepository)
    repository.create_staging.return_value = (SimpleNamespace(id=identifier), True)
    repository.abort_staging.return_value = True
    if failure == "directory_sync":

        def unavailable(fd: int) -> None:
            assert stat.S_ISDIR(os.fstat(fd).st_mode)
            raise OSError(errno.EIO, "simulated directory sync failure")

        monkeypatch.setattr(os, "fsync", unavailable)
    else:
        repository.publish_staging.side_effect = OSError(errno.EIO, "simulated publish failure")
    monkeypatch.setattr(routing, "job_repository", lambda: repository)
    monkeypatch.setattr(routing, "artifact_store", lambda: store)
    with pytest.raises(OSError, match="simulated"):
        routing.enqueue("office_review", input_bytes=source, keys_bytes=b"options", immutable_office_original=path)
    repository.abort_staging.assert_called_once_with(identifier, "staging_failed")
    assert repository.publish_staging.call_count == int(failure == "database_publish")
    assert not store.exists(identifier, "input")
    assert path.read_bytes() == source
