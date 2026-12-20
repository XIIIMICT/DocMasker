"""Stream PDF work to a version-checked private runner, with no fallback."""

import re
import socket
import stat
import sys
import time
from collections.abc import Callable
from pathlib import Path

from src.config import get_settings
from src.masking.config import get_config

from .limits import PdfReviewError
from .runtime import bind, detector_settings
from .wire import HEADER, INVALID, MAGIC, MAX_REQUEST, MAX_RESPONSE, OK, PROBE, RUN, check_peer, header, receive


def _connect(path: str) -> socket.socket:
    if sys.platform != "linux" or not path:
        raise ConnectionError
    metadata = Path(path).lstat()
    if (
        not stat.S_ISSOCK(metadata.st_mode)
        or stat.S_IMODE(metadata.st_mode) != 0o600
        or (metadata.st_uid, metadata.st_gid) != (100, 101)
    ):
        raise PermissionError
    channel = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        channel.settimeout(10.0)
        channel.connect(path)
        check_peer(channel)
        return channel  # noqa: TRY300
    except Exception:
        channel.close()
        raise


def available(path: str | None = None) -> str | None:
    try:
        with _connect(path or get_settings().basic_pdf_socket) as channel:
            channel.sendall(HEADER.pack(MAGIC, PROBE, 0))
            code, size = header(channel, time.monotonic() + 2)
            if code != OK or size != 64:
                return None
            value = receive(channel, size, deadline=time.monotonic() + 2).decode("ascii")
            if not re.fullmatch(r"[a-f0-9]{64}", value):
                return None
            return bind(value, get_config().digest, detector_settings(get_settings()))
    except OSError, UnicodeError, ValueError:
        return None


def run(
    source: Path,
    destination: Path,
    *,
    checkpoint: Callable[[], None],
    path: str | None = None,
) -> None:
    size = source.stat().st_size
    if not 0 < size <= MAX_REQUEST:
        msg = "pdf_request_limit"
        raise PdfReviewError(msg)
    try:
        with _connect(path or get_settings().basic_pdf_socket) as channel, source.open("rb") as stream:
            channel.sendall(HEADER.pack(MAGIC, RUN, size))
            while chunk := stream.read(256 * 1024):
                checkpoint()
                channel.sendall(chunk)
            deadline = time.monotonic() + 960
            code, length = header(channel, deadline, checkpoint)
            if code == INVALID:
                raw = receive(channel, min(length, 64), deadline=deadline, checkpoint=checkpoint)
                reason = raw.decode("ascii", errors="ignore")
                raise PdfReviewError(  # noqa: TRY301
                    reason if re.fullmatch(r"pdf_[a-z0-9_]{1,60}", reason) else "pdf_processing_failed"
                )
            if code != OK or not 0 < length <= MAX_RESPONSE:
                raise ConnectionError
            with destination.open("xb") as output:
                remaining = length
                while remaining:
                    chunk = receive(channel, min(remaining, 256 * 1024), deadline=deadline, checkpoint=checkpoint)
                    output.write(chunk)
                    remaining -= len(chunk)
    except PdfReviewError:
        raise
    except (OSError, ValueError) as error:
        msg = "pdf_runner_unavailable"
        raise PdfReviewError(msg) from error
