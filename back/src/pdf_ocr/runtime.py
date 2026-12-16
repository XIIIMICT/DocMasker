"""Value-free cache identity for the local executable and language weights."""

import hashlib
import os
import shutil
from pathlib import Path

from src.masking.config import get_config

from .limits import DPI, PIPELINE_VERSION

OCR_POLICY_VERSION = "tesseract-crop-batch-v1-pdf-fonts-v1"


def digest() -> str:
    signature = hashlib.sha256(f"{PIPELINE_VERSION}:{DPI}:{OCR_POLICY_VERSION}".encode())
    signature.update(get_config().digest.encode())
    command = shutil.which(os.getenv("TESSERACT_CMD", "tesseract"))
    paths = [Path(command)] if command else []
    roots = (
        [Path(os.environ["TESSDATA_PREFIX"])]
        if os.getenv("TESSDATA_PREFIX")
        else [Path("/usr/share/tessdata"), Path("/opt/homebrew/share/tessdata")]
    )
    for language in ("rus", "eng", "osd"):
        model = next(
            (root / f"{language}.traineddata" for root in roots if (root / f"{language}.traineddata").is_file()), None
        )
        if model:
            paths.append(model)
    for path in paths:
        with path.open("rb") as stream:
            signature.update(hashlib.file_digest(stream, "sha256").digest())
    return signature.hexdigest()
