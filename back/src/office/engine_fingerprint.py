"""Identity of the parser code and installed libraries used by a handler."""

import hashlib
import sys
from functools import lru_cache
from importlib.metadata import version
from pathlib import Path


@lru_cache(maxsize=1)
def fingerprint() -> str:
    root = Path(__file__).resolve().parents[2]
    digest = hashlib.sha256(f"docmasker-office-handler-v1:{sys.version_info.major}.{sys.version_info.minor}".encode())
    for package in ("natasha", "openpyxl", "lxml", "cryptography", "python-docx", "pillow", "py-yaml12"):
        digest.update(f"{package}:{version(package)}\n".encode())
    for folder in (root / "src" / "office", root / "src" / "masking"):
        for path in sorted(folder.rglob("*.py")):
            digest.update(path.relative_to(root).as_posix().encode())
            digest.update(path.read_bytes())
    return digest.hexdigest()
