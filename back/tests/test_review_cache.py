"""Review metadata never outlives its bounds or returns an expired entry."""

from src.masking import review_cache
from src.masking.review_cache import ReviewCache


def test_review_cache_bounds_memory_and_uses_recent_entries() -> None:
    cache = ReviewCache(max_entries=2, max_bytes=6)
    cache.put(b"a", b"one")
    cache.put(b"b", b"two")
    assert cache.get(b"a") == b"one"
    cache.put(b"c", b"tri")
    assert cache.get(b"b") is None
    cache.put(b"a", b"four")
    assert cache.get(b"c") is None
    cache.put(b"large", b"oversized")
    assert cache.get(b"large") is None
    assert cache.get(b"a") == b"four"


def test_review_cache_expiry_and_disabled_capacity(monkeypatch) -> None:
    now = [1.0]
    monkeypatch.setattr(review_cache, "monotonic", lambda: now[0])
    cache = ReviewCache(ttl=2)
    cache.put(b"a", b"data")
    now[0] = 3.0
    assert cache.get(b"a") is None
    disabled = ReviewCache(max_entries=0)
    disabled.put(b"a", b"data")
    assert disabled.get(b"a") is None
