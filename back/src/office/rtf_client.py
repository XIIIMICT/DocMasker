"""Check the handler identity and verify the normalized DOCX independently."""

import socket
import stat
import sys
import time
from collections.abc import Callable
from pathlib import Path

from src.config import get_settings
from src.masking.docx_validation import upload_limits, validate_docx_package
from src.masking.rtf_input import RtfInputError, scan_rtf_for_external_fields, validate_rtf_input
from src.office.docx import normalize_docx
from src.office.errors import OfficeContentError
from src.office.rtf import install_metadata, inventory, refuse_external_relationships, verify_conversion
from src.office.rtf_wire import (
    CONVERT,
    CONVERTER_VERSION,
    HEADER,
    INVALID,
    MAGIC,
    MAX_INPUT,
    MAX_OUTPUT,
    OK,
    PROBE,
    check_peer,
    header,
    receive,
)

__all__ = ["CONVERTER_VERSION", "convert_rtf", "rtf_available"]


def _exchange(data: bytes | None, checkpoint: Callable[[], None] | None = None) -> bytes:
    path = get_settings().office_runner_socket
    if sys.platform != "linux" or not path:
        raise ConnectionError
    metadata = Path(path).lstat()
    if (
        not stat.S_ISSOCK(metadata.st_mode)
        or stat.S_IMODE(metadata.st_mode) != 0o600
        or (metadata.st_uid, metadata.st_gid) != (100, 101)
    ):
        raise PermissionError
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as channel:
        channel.settimeout(1.0)
        channel.connect(path)
        check_peer(channel)
        action = PROBE if data is None else CONVERT
        channel.sendall(HEADER.pack(MAGIC, action, len(data) if data else 0))
        if data is not None:
            channel.settimeout(10.0)
            channel.sendall(data)
        deadline = time.monotonic() + (1.0 if data is None else 130.0)
        status, size = header(channel, deadline, checkpoint)
        if status == INVALID:
            code = "conversion_failed"
            raise OfficeContentError(code)
        if status != OK or size > MAX_OUTPUT or (data is None) != (size == 0):
            raise ConnectionError
        return receive(channel, size, deadline=deadline, checkpoint=checkpoint)


def rtf_available() -> bool:
    try:
        _exchange(None)
    except OSError, OfficeContentError:
        return False
    return True


def convert_rtf(source: bytes, *, checkpoint: Callable[[], None] | None = None) -> bytes:
    if len(source) > MAX_INPUT:
        code = "file_too_large"
        raise OfficeContentError(code)
    try:
        validate_rtf_input(source)
        scan = scan_rtf_for_external_fields(source)
        if not scan.complete or scan.findings:
            code = "rtf_active_content"
            raise OfficeContentError(code)
        expected = inventory(source)
    except RtfInputError as error:
        code = "unsupported_rtf"
        raise OfficeContentError(code) from error
    if checkpoint:
        checkpoint()
    try:
        converted = _exchange(source, checkpoint)
    except OSError as error:
        code = "native_unavailable"
        raise OfficeContentError(code) from error
    if checkpoint:
        checkpoint()
    try:
        validate_docx_package(converted, upload_limits())
        refuse_external_relationships(converted)
        normalized = normalize_docx(install_metadata(converted, expected.metadata), strip_unbound_xml=False)
        verify_conversion(expected, normalized)
    except OfficeContentError:
        raise
    except Exception as error:
        code = "conversion_failed"
        raise OfficeContentError(code) from error
    return normalized
