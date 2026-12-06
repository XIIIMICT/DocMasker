"""Warm one thread-local detector instance before serving work."""

import threading

from .rule_based import get_masker

# Synthetic, fixed input exercises the expensive Natasha paths without using
# uploaded content or logging detector results.
_WARMUP_TEXT = (
    "Иван Иванович Иванов, телефон +7 (900) 123-45-67; адрес: г. Москва, ул. Тверская, д. 1; СНИЛС: 112-233-445 95."
)


def warm_detector_slot(barrier: threading.Barrier) -> None:
    """Initialize and exercise the detector in this executor's thread."""
    get_masker().detect(_WARMUP_TEXT, prefilter=True)
    barrier.wait(timeout=60)
