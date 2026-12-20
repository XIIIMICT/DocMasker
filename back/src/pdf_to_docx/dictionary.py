"""Verify the pinned offline dictionary and its attribution before use."""

import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "config" / "ocr"
EXPECTED = {
    "ru_RU.aff": "38ce7d4af78e211e9bafe4bf7e3d6a2c420591136cb738ec6648f8fdf6524cd7",
    "ru_RU.dic": "f6047416a0204adbecf3a451b874ec8a97ee37e2cbc714466ef04d8dbcc0d6fc",
    "README_ru_RU.txt": "262af2f6ad70a61e5ee1332ff44fa8ee50edca819cf33207d8ad6ba6a0c9be52",
}


def verify() -> None:
    try:
        metadata = json.loads((ROOT / "SOURCE.json").read_bytes())
        if metadata.get("sha256") != EXPECTED:
            raise ValueError  # noqa: TRY301
        for name, expected in EXPECTED.items():
            with (ROOT / name).open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                    raise ValueError  # noqa: TRY301
    except OSError, ValueError, TypeError:
        msg = "pdf_dictionary_unavailable"
        raise RuntimeError(msg) from None
