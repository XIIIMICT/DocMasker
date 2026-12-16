"""Serialize owner queue admission and removal on the shared artifact volume."""

import fcntl
import hashlib
from collections.abc import Callable
from functools import wraps
from typing import Concatenate

from src.auth.context import owner_id

from .dependencies import artifact_store
from .models import JobKind


def owner_serialized[**P, R](operation: Callable[P, R]) -> Callable[P, R]:
    @wraps(operation)
    def locked(*args: P.args, **kwargs: P.kwargs) -> R:
        owner = owner_id()
        if owner is None:
            return operation(*args, **kwargs)
        directory = artifact_store().path_for("00000000-0000-4000-8000-000000000000", "input").parent / ".admission"
        directory.mkdir(mode=0o700, exist_ok=True)
        identifier = hashlib.sha256(owner.encode()).hexdigest()
        with (directory / identifier).open("a+b") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            return operation(*args, **kwargs)

    return locked


def pdf_admission[**P, R](operation: Callable[Concatenate[JobKind, P], R]) -> Callable[Concatenate[JobKind, P], R]:
    """Keep PDF publication atomic with deletion without inverting Office locks."""
    serialized = owner_serialized(operation)

    @wraps(operation)
    def dispatch(kind: JobKind, *args: P.args, **kwargs: P.kwargs) -> R:
        if kind in ("review_pdf", "apply_pdf"):
            return serialized(kind, *args, **kwargs)
        return operation(kind, *args, **kwargs)

    return dispatch
