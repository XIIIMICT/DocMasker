"""Bounded private review archive extraction used inside the PDF handler."""

import io
import zipfile
from pathlib import Path

from .limits import MAX_ARTIFACT_BYTES, MAX_PAGES, PdfReviewError


def unpack(data: bytes, folder: Path, *, review: bool = False) -> None:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            infos = archive.infolist()
            names = [entry.filename for entry in infos]
            allowed = (
                {"review.json", *(f"page-{number:04d}.png" for number in range(1, MAX_PAGES + 1))}
                if review
                else {"masked.pdf", "keys.yaml"}
            )
            if not infos or len(names) != len(set(names)) or not set(names) <= allowed:
                msg = "pdf_invalid_keys"
                raise PdfReviewError(msg)
            if not review and set(names) != allowed:
                msg = "pdf_invalid_keys"
                raise PdfReviewError(msg)
            if sum(entry.file_size for entry in infos) > MAX_ARTIFACT_BYTES:
                msg = "pdf_recovery_limit"
                raise PdfReviewError(msg)
            total = 0
            for entry in infos:
                if entry.flag_bits & 1 or entry.is_dir():
                    msg = "pdf_invalid_keys"
                    raise PdfReviewError(msg)
                with archive.open(entry) as source, (folder / entry.filename).open("xb") as target:
                    while chunk := source.read(65536):
                        total += len(chunk)
                        if total > MAX_ARTIFACT_BYTES:
                            msg = "pdf_recovery_limit"
                            raise PdfReviewError(msg)
                        target.write(chunk)
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError, OSError) as error:
        msg = "pdf_invalid_keys"
        raise PdfReviewError(msg) from error
