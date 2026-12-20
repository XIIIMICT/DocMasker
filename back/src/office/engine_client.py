"""Bounded, version-checked Office handler transport with no fallback."""

import json
import os
import re
import tempfile
import time
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

from src.config import get_settings
from src.jobs.operations import JobExecutionError
from src.pdf_ocr.client import _connect, run
from src.pdf_ocr.limits import PdfReviewError
from src.pdf_ocr.requests import _config
from src.pdf_ocr.runtime import detector_settings
from src.pdf_ocr.wire import HEADER, MAGIC, OK, PROBE, header, receive

from .engine_fingerprint import fingerprint

_LIMIT = 40 * 1024**2
_ALLOWED = {
    "normalized.docx",
    "normalized.xlsx",
    "analysis.json",
    "result.docx",
    "result.xlsx",
    "result.json",
    "keys.yaml",
    "binding.json",
    "original.docx",
    "original.xlsx",
    "original.xlsm",
    "original.rtf",
}


def available(path: str | None = None) -> bool:
    try:
        with _connect(path or get_settings().basic_office_socket) as channel:
            channel.sendall(HEADER.pack(MAGIC, PROBE, 0))
            code, size = header(channel, time.monotonic() + 2)
            if code != OK or size != 64:
                return False
            remote = receive(channel, size, deadline=time.monotonic() + 2).decode("ascii")
            return bool(re.fullmatch(r"[a-f0-9]{64}", remote) and remote == fingerprint())
    except OSError, UnicodeError, ValueError, ImportError:
        return False


def execute(
    root: Path,
    source: bytes,
    options: dict[str, Any],
    inputs: dict[str, bytes],
    *,
    checkpoint: Callable[[], None],
    path: str | None = None,
) -> dict[str, bytes]:
    route = path or get_settings().basic_office_socket
    if not available(route):
        msg = "native_unavailable"
        raise JobExecutionError(msg, retryable=True)
    descriptors = [tempfile.mkstemp(prefix=".dm-office-", dir=root) for _ in range(2)]
    for descriptor, _ in descriptors:
        os.close(descriptor)
    request, response = (Path(name) for _, name in descriptors)
    response.unlink()
    try:
        if len(source) > _LIMIT or any(len(value) > _LIMIT for value in inputs.values()):
            msg = "invalid_input"
            raise JobExecutionError(msg)
        options = {**options, "detector_settings": detector_settings(get_settings())}
        with zipfile.ZipFile(request, "w", zipfile.ZIP_STORED) as archive:
            _config(archive)
            archive.writestr("options.json", json.dumps(options, ensure_ascii=False, separators=(",", ":")).encode())
            archive.writestr("source", source)
            for name, value in inputs.items():
                if name not in {"original", "capsule", "analysis.json", "decisions.json", "handoff.json"}:
                    msg = "invalid_configuration"
                    raise JobExecutionError(msg)
                archive.writestr(name, value)
        run(request, response, checkpoint=checkpoint, path=route)
        result: dict[str, bytes] = {}
        with zipfile.ZipFile(response) as archive:
            entries = archive.infolist()
            names = [entry.filename for entry in entries]
            if (
                not names
                or len(names) != len(set(names))
                or any(
                    name not in _ALLOWED
                    and name != "batch-manifest.json"
                    and not re.fullmatch(r"batch-[0-9]{3}\.(?:docx|rtf|xlsx|xlsm)", name)
                    for name in names
                )
            ):
                msg = "invalid_configuration"
                raise JobExecutionError(msg)
            for entry in entries:
                checkpoint()
                if entry.is_dir() or entry.flag_bits & 1 or entry.file_size > _LIMIT:
                    msg = "invalid_configuration"
                    raise JobExecutionError(msg)
                with archive.open(entry) as stream:
                    data = stream.read(_LIMIT + 1)
                if len(data) != entry.file_size:
                    msg = "invalid_configuration"
                    raise JobExecutionError(msg)
                result[entry.filename] = data
        return result  # noqa: TRY300
    except PdfReviewError as error:
        code = error.code.removeprefix("pdf_")
        raise JobExecutionError(
            "native_unavailable" if code == "runner_unavailable" else code, retryable=code == "runner_unavailable"
        ) from error
    finally:
        request.unlink(missing_ok=True)
        response.unlink(missing_ok=True)
