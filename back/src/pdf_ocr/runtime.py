"""Bind PDF analysis to the isolated handler and the current masking rules."""

import hashlib
import json
import os
import shutil
from importlib.metadata import version
from pathlib import Path

from src.config import Settings, get_settings
from src.masking.config import get_config

from .limits import DPI, PIPELINE_VERSION

OCR_POLICY_VERSION = "tesseract-crop-batch-v1-pdf-fonts-v1"


def fingerprint() -> str:
    from src.pdf_to_docx.dictionary import EXPECTED, verify  # noqa: PLC0415

    verify()
    signature = hashlib.sha256(f"{PIPELINE_VERSION}:{DPI}:{OCR_POLICY_VERSION}:{version('pypdfium2')}".encode())
    signature.update("|".join(EXPECTED.values()).encode())
    command = shutil.which(os.getenv("TESSERACT_CMD", "tesseract"))
    if not command:
        msg = "pdf_runtime_unavailable"
        raise RuntimeError(msg)
    root = Path(os.getenv("TESSDATA_PREFIX", "/usr/share/tesseract-ocr/5/tessdata"))
    paths = [Path(command), *(root / f"{language}.traineddata" for language in ("rus", "eng"))]
    for path in paths:
        with path.open("rb") as stream:
            signature.update(hashlib.file_digest(stream, "sha256").digest())
    return signature.hexdigest()


def detector_settings(settings: Settings) -> dict[str, int]:
    return {
        "MASKING_RULESET_VERSION": settings.masking_ruleset_version,
        "DETECTION_MIN_CHARS": settings.detection_min_chars,
        "DETECTION_CHUNK_CHARS": settings.detection_chunk_chars,
        "DETECTION_OVERLAP_CHARS": settings.detection_overlap_chars,
        "DETECTION_MAX_WINDOW_CHARS": settings.detection_max_window_chars,
    }


def bind(handler: str, config: str, settings: dict[str, int]) -> str:
    return hashlib.sha256(
        json.dumps({"handler": handler, "config": config, "settings": settings}, sort_keys=True).encode()
    ).hexdigest()


def digest() -> str:
    return bind(fingerprint(), get_config().digest, detector_settings(get_settings()))
