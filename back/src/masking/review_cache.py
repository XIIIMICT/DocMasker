"""Bounded, process-local review metadata cache; never stores uploaded files."""

from collections import OrderedDict
from dataclasses import dataclass
from threading import Lock
from time import monotonic


@dataclass(frozen=True)
class _Entry:
    expires: float
    value: bytes


class ReviewCache:
    """Retain immutable metadata briefly without disk, shared services or logging."""

    def __init__(self, *, max_entries: int = 8, max_bytes: int = 8 * 1024 * 1024, ttl: float = 300) -> None:
        self.max_entries = max_entries
        self.max_bytes = max_bytes
        self.ttl = ttl
        self._entries: OrderedDict[bytes, _Entry] = OrderedDict()
        self._size = 0
        self._lock = Lock()

    def _remove(self, key: bytes) -> None:
        self._size -= len(self._entries.pop(key).value)

    def _expire(self, now: float) -> None:
        for key, entry in list(self._entries.items()):
            if entry.expires <= now:
                self._remove(key)

    def get(self, key: bytes) -> bytes | None:
        with self._lock:
            self._expire(monotonic())
            entry = self._entries.get(key)
            if entry is None:
                return None
            self._entries.move_to_end(key)
            return entry.value

    def put(self, key: bytes, value: bytes) -> None:
        with self._lock:
            now = monotonic()
            self._expire(now)
            if key in self._entries:
                self._remove(key)
            if len(value) > self.max_bytes or self.max_entries < 1:
                return
            while self._entries and (
                len(self._entries) >= self.max_entries or self._size + len(value) > self.max_bytes
            ):
                self._remove(next(iter(self._entries)))
            self._entries[key] = _Entry(now + self.ttl, value)
            self._size += len(value)
