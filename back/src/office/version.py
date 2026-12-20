"""One confirmation compatibility identity, independent of document parsing."""

import hashlib

from src.masking.config import get_config


def engine_version() -> str:
    return hashlib.sha256(("office-v4:" + get_config().digest).encode()).hexdigest()
