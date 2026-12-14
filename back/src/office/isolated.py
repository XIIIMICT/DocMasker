"""Bounded private Unix transport to the credential-free Linux parser service."""

from __future__ import annotations

import json
import os
import re
import shutil
import socket
import stat
import time
import uuid
from collections.abc import Callable
from pathlib import Path

from src.config import get_settings
from src.office.recovery import MAX_ORIGINAL

ERRORS = frozenset(
    {
        "pdf_invalid_keys",
        "pdf_keys_mismatch",
        "pdf_recovery_limit",
        "pdf_page_limit",
        "pdf_pixel_limit",
        "pdf_stale_review",
        "pdf_unresolved",
        "pdf_page_unreviewed",
        "pdf_invalid_region",
        "pdf_runtime_mismatch",
        "pdf_processing_failed",
        "pdf_time_limit",
        "pdf_memory_limit",
        "unsupported_content",
        "unsupported_word_field",
        "docx_custom_xml",
        "external_relationship",
        "unreviewable_content",
        "accepted_value_remains",
        "pending_decisions",
        "no_matches_confirmation_required",
        "invalid_document",
        "cancelled",
        "native_error",
        "native_timeout",
        "native_memory_limit",
        "native_disk_limit",
        "native_unavailable",
        "unsupported_workbook",
        "unsupported_formula",
        "formula_target",
        "xlsm_disabled",
        "unnormalized_workbook",
        "unsupported_rtf",
        "rtf_opaque_payload",
        "rtf_active_content",
        "rtf_settings_text",
        "converter_unavailable",
        "converter_version",
        "conversion_failed",
        "conversion_mismatch",
        "batch_archive_too_large",
        "batch_entry_count",
        "duplicate_batch_path",
        "invalid_batch_member",
        "invalid_batch_path",
        "batch_member_too_large",
        "batch_expanded_too_large",
        "nested_batch_archive",
        "invalid_batch_archive",
    }
)


class OfficeNativeError(ValueError):
    """Fixed safe code, never a parser message or input value."""

    def __init__(self, code: str, locations: object = None) -> None:
        super().__init__(code)
        self.locations = (
            [
                item
                for item in locations
                if isinstance(item, dict)
                and set(item) == {"sheet_index", "cell"}
                and type(item["sheet_index"]) is int
                and 1 <= item["sheet_index"] <= 10000
                and isinstance(item["cell"], str)
                and re.fullmatch(r"[A-Z]{1,3}[1-9][0-9]{0,6}", item["cell"])
            ]
            if isinstance(locations, list) and len(locations) <= 20
            else []
        )


def _read(path: Path, limit: int) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            message = "native_error"
            raise OfficeNativeError(message)
        data = stream.read(limit + 1)
    if len(data) > limit:
        message = "native_disk_limit"
        raise OfficeNativeError(message)
    return data


def _config_snapshot(directory: Path) -> None:
    root = Path(get_settings().masking_config_dir)
    output = directory / "config"
    output.mkdir(mode=0o700)
    known = [root / name for name in ("labels.yaml", "review_types.yaml", "exceptions.yaml", "exceptions.example.yaml")]
    known.extend((root / "lexicons").glob("*.yaml"))
    total = 0
    for source in known:
        if not source.is_file():
            continue
        data = _read(source, 8 * 1024**2)
        total += len(data)
        if total > 16 * 1024**2:
            message = "native_error"
            raise OfficeNativeError(message)
        target = output / source.relative_to(root)
        target.parent.mkdir(mode=0o700, exist_ok=True)
        target.write_bytes(data)
        target.chmod(0o600)


def run(
    source: bytes,
    request: dict,
    *,
    checkpoint: Callable[[], None] = lambda: None,
    pdf_folder: Path | None = None,
    progress: Callable[[int], None] | None = None,
) -> dict[str, bytes]:
    """Only a complete bounded response is returned; no unconfined fallback."""
    settings = get_settings()
    pdf = pdf_folder is not None
    if not settings.office_runner_socket or len(source) > (128 * 1024**2 if pdf else MAX_ORIGINAL):
        message = "native_unavailable"
        raise OfficeNativeError(message)
    strict = request.get("strict") is True
    if strict and not settings.strict_runner_socket:
        message = "native_unavailable"
        raise OfficeNativeError(message)
    socket_path = Path(settings.strict_runner_socket or "") if strict else Path(settings.office_runner_socket)
    if pdf:
        if not strict or not settings.strict_pdf_socket or request.get("kind") != "pdf":
            message = "native_unavailable"
            raise OfficeNativeError(message)
        socket_path = Path(settings.strict_pdf_socket)
    identifier = str(uuid.uuid4())
    directory = socket_path.parent / identifier
    acknowledged = False
    interrupted: Exception | None = None
    try:
        directory.mkdir(mode=0o700)
        _config_snapshot(directory)
        (directory / "input").write_bytes(source)
        (directory / "input").chmod(0o600)
        request = request | {
            "limits": {
                "seconds": settings.office_job_seconds,
                "memory": settings.office_job_memory_mb * 1024**2,
                "cpu": settings.office_job_cpu_seconds,
                "disk": settings.office_job_disk_mb * 1024**2,
            }
        }
        if pdf_folder is not None:
            from src.pdf_ocr.strict import transfer  # noqa: PLC0415

            work = directory / "pdf"
            work.mkdir(mode=0o700)
            transfer(pdf_folder, work, request["action"], outbound=False)
            request["limits"] = {"seconds": 900, "memory": 768 * 1024**2, "cpu": 600, "disk": 512 * 1024**2}
        encoded = json.dumps(request, ensure_ascii=False).encode()
        if len(encoded) > 4 * 1024**2:
            message = "invalid_document"
            raise OfficeNativeError(message)
        (directory / "request.json").write_bytes(encoded)
        (directory / "request.json").chmod(0o600)
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
            connection.settimeout(2)
            connection.connect(str(socket_path))
            if strict and connection.recv(1) != b"1":
                message = "native_unavailable"
                raise OfficeNativeError(message)
            connection.sendall((identifier + "\n").encode())
            connection.settimeout(0.25)
            deadline = time.monotonic() + request["limits"]["seconds"] + 10
            answer = b""
            while b"\n" not in answer:
                try:
                    checkpoint()
                except Exception as error:  # noqa: BLE001 - preserve cancellation/fencing after native acknowledgement
                    if interrupted is None:
                        interrupted = error
                        (directory / "cancel").touch(mode=0o600)
                        deadline = min(deadline, time.monotonic() + 5)
                if time.monotonic() > deadline:
                    message = "native_timeout"
                    raise OfficeNativeError(message)
                try:
                    chunk = connection.recv(1024)
                except TimeoutError:
                    if progress and pdf:
                        status = directory / "pdf" / "progress"
                        if status.is_file():
                            value = _read(status, 16)
                            if value.isdigit() and int(value) <= 100:
                                progress(int(value))
                    continue
                if not chunk or len(answer) + len(chunk) > 4096:
                    message = "native_error"
                    raise OfficeNativeError(message)
                answer += chunk
            meta = json.loads(answer)
            acknowledged = True
            if interrupted is not None:
                raise interrupted
            if not isinstance(meta, dict) or meta.get("ok") is not True:
                code = meta.get("code") if isinstance(meta, dict) else None
                raise OfficeNativeError(code if isinstance(code, str) and code in ERRORS else "native_error")
        response = json.loads(_read(directory / "response.json", 4096))
        if not isinstance(response, dict) or response.get("ok") is not True:
            code = response.get("code") if isinstance(response, dict) else None
            raise OfficeNativeError(
                code if isinstance(code, str) and code in ERRORS else "native_error",
                response.get("locations") if isinstance(response, dict) else None,
            )
        if pdf_folder is not None:
            from src.pdf_ocr.strict import transfer  # noqa: PLC0415

            transfer(directory / "pdf", pdf_folder, request["action"], outbound=True)
            return {}
        if request.get("kind") == "txt":
            return {"result.json": _read(directory / "result.json", 8 * 1024**2)}
        if request["action"] == "batch":
            inventory = _read(directory / "batch.json", 65536)
            entries = json.loads(inventory)["entries"]
            if not isinstance(entries, list) or len(entries) > 20:
                message = "invalid_document"
                raise OfficeNativeError(message)
            values = {"batch.json": inventory}
            for entry in entries:
                name = entry.get("artifact")
                if name is not None:
                    index = entry.get("index")
                    if type(index) is not int or not 0 <= index < 20 or name != f"entry-{index:03d}.input":
                        message = "invalid_document"
                        raise OfficeNativeError(message)
                    values[name] = _read(directory / name, MAX_ORIGINAL)
            if sum(len(value) for value in values.values()) > 101 * 1024**2:
                message = "native_disk_limit"
                raise OfficeNativeError(message)
            return values
        names = {"source.docx": MAX_ORIGINAL}
        if request["action"] == "review":
            names["review.json"] = 16 * 1024**2
        elif directory.is_dir():
            names |= {"masked.docx": MAX_ORIGINAL, "mapping.yaml": 1024**2, "binding.json": 64 * 1024}
        return {name: _read(directory / name, limit) for name, limit in names.items()}
    except (OSError, ValueError, KeyError) as error:
        if isinstance(error, OfficeNativeError):
            raise
        message = "native_unavailable"
        raise OfficeNativeError(message) from None
    finally:
        if acknowledged or not (directory / "policy.json").exists():
            shutil.rmtree(directory, ignore_errors=True)
        else:
            # Keep cancellation visible to a disconnected service. Its bounded
            # orphan sweep removes this folder only after the native time limit.
            (directory / "cancel").touch(mode=0o600, exist_ok=True)
