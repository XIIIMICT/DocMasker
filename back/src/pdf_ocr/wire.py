"""Bounded framing for the credential-free PDF runner socket."""

import socket
import struct
from collections.abc import Callable

from src.office.rtf_wire import check_peer, receive

__all__ = ["check_peer", "receive"]

MAGIC = b"docmasker:pdf-runner:1"
HEADER = struct.Struct(f"!{len(MAGIC)}sBQ")
MAX_REQUEST = 160 * 1024**2
MAX_RESPONSE = 160 * 1024**2
RUN, PROBE = 1, 2
OK, UNAVAILABLE, INVALID = 0, 1, 2


def header(channel: socket.socket, deadline: float, checkpoint: Callable[[], None] | None = None) -> tuple[int, int]:
    magic, code, size = HEADER.unpack(receive(channel, HEADER.size, deadline=deadline, checkpoint=checkpoint))
    if magic != MAGIC:
        raise ConnectionError
    return code, size
