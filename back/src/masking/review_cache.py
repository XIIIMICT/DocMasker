"""Bounded, process-local review metadata cache; never stores uploaded files."""

from collections import OrderedDict
from dataclasses import dataclass
from threading import Lock
from time import monotonic

from src.auth.context import owner_id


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
        self._entries: OrderedDict[tuple[str | None, bytes], _Entry] = OrderedDict()
        self._size = 0
        self._lock = Lock()

    def _remove(self, key: tuple[str | None, bytes]) -> None:
        self._size -= len(self._entries.pop(key).value)

    def _expire(self, now: float) -> None:
        for key, entry in list(self._entries.items()):
            if entry.expires <= now:
                self._remove(key)

    def get(self, key: bytes) -> bytes | None:
        scoped = (owner_id(), key)
        with self._lock:
            self._expire(monotonic())
            entry = self._entries.get(scoped)
            if entry is None:
                return None
            self._entries.move_to_end(scoped)
            return entry.value

    def put(self, key: bytes, value: bytes) -> None:
        scoped = (owner_id(), key)
        with self._lock:
            now = monotonic()
            self._expire(now)
            if scoped in self._entries:
                self._remove(scoped)
            if len(value) > self.max_bytes or self.max_entries < 1:
                return
            while self._entries and (
                len(self._entries) >= self.max_entries or self._size + len(value) > self.max_bytes
            ):
                self._remove(next(iter(self._entries)))
            self._entries[scoped] = _Entry(now + self.ttl, value)
            self._size += len(value)
