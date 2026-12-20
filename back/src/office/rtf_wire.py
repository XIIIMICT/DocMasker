"""Bounded framing for the private single-operation RTF socket."""

import os
import select
import socket
import struct
import sys
import time
from collections.abc import Callable

CONVERTER_VERSION = "libreoffice-26_8_2_2"
MAGIC = f"docmasker:rtf:1:{CONVERTER_VERSION}".encode("ascii")
HEADER = struct.Struct(f"!{len(MAGIC)}sBI")
MAX_INPUT = 8 * 1024**2
MAX_OUTPUT = 25 * 1024**2
CONVERT, PROBE = 1, 2
OK, UNAVAILABLE, INVALID = 0, 1, 2


def check_peer(channel: socket.socket) -> None:
    if sys.platform != "linux":
        raise PermissionError
    credentials = channel.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
    _pid, uid, gid = struct.unpack("3i", credentials)
    if (uid, gid) != (100, 101) or uid != os.getuid() or gid != os.getgid():
        raise PermissionError


def receive(
    channel: socket.socket,
    size: int,
    *,
    deadline: float,
    checkpoint: Callable[[], None] | None = None,
) -> bytes:
    data = bytearray()
    while len(data) < size:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError
        if checkpoint is not None:
            checkpoint()
        if not select.select([channel], [], [], min(0.5, remaining))[0]:
            continue
        chunk = channel.recv(min(size - len(data), 256 * 1024))
        if not chunk:
            raise ConnectionError
        data.extend(chunk)
    return bytes(data)


def header(channel: socket.socket, deadline: float, checkpoint: Callable[[], None] | None = None) -> tuple[int, int]:
    magic, code, size = HEADER.unpack(receive(channel, HEADER.size, deadline=deadline, checkpoint=checkpoint))
    if magic != MAGIC:
        raise ConnectionError
    return code, size
