"""Build bounded, source-bound PDF runner requests in the private job spool."""

import hashlib
import json
import os
import re
import tempfile
import zipfile
from collections.abc import Generator
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import Any

from src.config import get_settings
from src.jobs.dependencies import artifact_store, job_repository
from src.jobs.models import Job  # noqa: TC001 - shared runtime protocol
from src.jobs.repository import JobNotFoundError

from .limits import MAX_ARTIFACT_BYTES, PdfReviewError
from .runtime import detector_settings
from .wire import MAX_REQUEST

_PREVIOUS = re.compile(r"(?:review\.json|page-[0-9]{4}\.png|source\.pdf)\Z")
_MAX_REVIEW = 16 * 1024**2
_MAX_EDIT = 4 * 1024**2


def result_path(owner: str, identifier: str, kinds: set[str]) -> tuple[Job, Path]:
    job = job_repository().get(identifier, owner_sub=owner)
    if job.kind not in kinds or job.status != "succeeded" or not job.result_key:
        raise JobNotFoundError(identifier)
    store = artifact_store()
    path = store.path_for(job.id, "result") if job.result_key == "result" else store.path_for_result(job.result_key)
    if not path.is_file():
        raise JobNotFoundError(identifier)
    return job, path


def read_review(path: Path) -> dict[str, Any]:
    try:
        with zipfile.ZipFile(path) as archive:
            info = archive.getinfo("review.json")
            if info.file_size > _MAX_REVIEW:
                msg = "pdf_artifact_limit"
                raise PdfReviewError(msg)
            with archive.open(info) as stream:
                content = stream.read(_MAX_REVIEW + 1)
        value = json.loads(content)
        if not isinstance(value, dict):
            msg = "pdf_processing_failed"
            raise PdfReviewError(msg)
        return value  # noqa: TRY300
    except (zipfile.BadZipFile, KeyError, ValueError, OSError) as error:
        msg = "pdf_processing_failed"
        raise PdfReviewError(msg) from error


def _config(archive: zipfile.ZipFile) -> None:
    root = Path(get_settings().masking_config_dir)
    if not root.is_dir():
        root = Path(__file__).resolve().parents[2] / "config" / "masking"
    files = [root / name for name in ("labels.yaml", "review_types.yaml", "exceptions.yaml", "exceptions.example.yaml")]
    files.extend(sorted((root / "lexicons").glob("*.yaml")))
    total = 0
    for path in files:
        if not path.is_file():
            continue
        if path.is_symlink():
            msg = "pdf_invalid_configuration"
            raise PdfReviewError(msg)
        data = path.read_bytes()
        total += len(data)
        if len(data) > 8 * 1024**2 or total > 16 * 1024**2:
            msg = "pdf_invalid_configuration"
            raise PdfReviewError(msg)
        archive.writestr("config/" + path.relative_to(root).as_posix(), data)


def _previous(archive: zipfile.ZipFile, source: Path) -> None:
    total = 0
    with zipfile.ZipFile(source) as previous:
        entries = previous.infolist()
        names = [entry.filename for entry in entries]
        if not entries or len(entries) > 42 or len(names) != len(set(names)) or "review.json" not in names:
            msg = "pdf_processing_failed"
            raise PdfReviewError(msg)
        for info in entries:
            if not _PREVIOUS.fullmatch(info.filename) or info.is_dir() or info.flag_bits & 1:
                msg = "pdf_processing_failed"
                raise PdfReviewError(msg)
            written = 0
            with previous.open(info) as reader, archive.open(info.filename, "w") as writer:
                while chunk := reader.read(256 * 1024):
                    written += len(chunk)
                    total += len(chunk)
                    if written > info.file_size or total > MAX_ARTIFACT_BYTES:
                        msg = "pdf_artifact_limit"
                        raise PdfReviewError(msg)
                    writer.write(chunk)
            if written != info.file_size:
                msg = "pdf_processing_failed"
                raise PdfReviewError(msg)


@contextmanager
def package(
    *,
    action: str,
    runtime: str,
    source: Path | None = None,
    previous: Path | None = None,
    request: dict[str, Any] | None = None,
    profile: dict[str, Any] | None = None,
    reversible: bool = False,
    rotation: dict[str, Any] | None = None,
    keys: Path | None = None,
) -> Generator[tuple[Path, str]]:
    options: dict[str, Any] = {
        "action": action,
        "runtime_digest": runtime,
        "detector_settings": detector_settings(get_settings()),
    }
    if profile is not None:
        options["profile_snapshot"] = profile
    if action == "convert_analyze":
        options["pipeline_version"] = "pdf-to-docx-v6"
    if reversible:
        options["reversible"] = True
    if rotation is not None:
        options["rotation"] = rotation
    request_data = (
        json.dumps(request, ensure_ascii=False, separators=(",", ":")).encode() if request is not None else None
    )
    if request_data is not None and len(request_data) > _MAX_EDIT:
        msg = "pdf_edit_limit"
        raise PdfReviewError(msg)
    descriptor, name = tempfile.mkstemp(prefix=".dm-pdf-request-", suffix=".zip", dir=artifact_store().root)
    os.close(descriptor)
    target = Path(name)
    try:
        with zipfile.ZipFile(target, "w", zipfile.ZIP_STORED, allowZip64=True) as archive:
            _config(archive)
            archive.writestr("options.json", json.dumps(options, separators=(",", ":")).encode())
            if source is not None:
                archive.write(source, "masked.pdf" if action == "restore" else "source.pdf")
            if keys is not None:
                archive.write(keys, "keys.yaml")
            if previous is not None:
                _previous(archive, previous)
            if request_data is not None:
                archive.writestr("request.json", request_data)
        if target.stat().st_size > MAX_REQUEST:
            msg = "pdf_request_limit"
            raise PdfReviewError(msg)
        with target.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        yield target, digest
    finally:
        with suppress(OSError):
            target.unlink(missing_ok=True)
