"""Bounded file exchange with the single-use PDF sandbox."""

import re
from collections.abc import Callable
from pathlib import Path

from src.office.isolated import OfficeNativeError, _read, run
from src.processing_profiles import ProcessingPolicy

from .limits import MAX_ARTIFACT_BYTES, MAX_PAGES, PdfReviewError

_OUTPUT = {
    "export": {"masked.pdf"},
    "export_archive": {"masked.pdf"},
    "apply_pdf": {"masked.pdf", "keys.yaml"},
    "restore_pdf": {"restored.pdf"},
}
_PAGE = re.compile(r"page-[0-9]{4}\.png")


def transfer(src: Path, dest: Path, action: str, *, outbound: bool) -> None:
    if action not in {*_OUTPUT, "analyze"}:
        raise ValueError
    names = {"options.json" if action == "analyze" else "request.json"}
    if outbound:
        names = _OUTPUT.get(action, set())
    if (outbound and action == "analyze") or (not outbound and action == "export"):
        pages = {f.name for f in src.iterdir() if _PAGE.fullmatch(f.name)}
        if not pages or len(pages) > MAX_PAGES:
            raise ValueError
        names = {"review.json", *pages, *names}
    if src.is_symlink() or dest.is_symlink():
        raise ValueError
    remaining = MAX_ARTIFACT_BYTES if outbound else MAX_ARTIFACT_BYTES + 2 * 1024**2
    for name in sorted(names):
        data = _read(src / name, remaining)
        remaining -= len(data)
        with (dest / name).open("xb") as stream:
            stream.write(data)


def process(
    action: str,
    folder: Path,
    source: Path | None,
    progress: Callable[[int], None] | None,
    checkpoint: Callable[[], None] | None,
    *,
    policy: ProcessingPolicy | None = None,
) -> None:
    try:
        data = _read(source, MAX_ARTIFACT_BYTES) if source is not None else b""
        run(
            data,
            {"kind": "pdf", "action": action, "strict": True},
            checkpoint=checkpoint or (lambda: None),
            pdf_folder=folder,
            progress=progress,
            policy=policy,
        )
    except (OSError, ValueError) as error:
        code = str(error) if isinstance(error, OfficeNativeError) else ""
        if code not in {
            "pdf_invalid_keys",
            "pdf_keys_mismatch",
            "pdf_recovery_limit",
            "pdf_page_limit",
            "pdf_pixel_limit",
            "pdf_stale_review",
            "pdf_unresolved",
            "pdf_page_unreviewed",
            "pdf_invalid_region",
            "pdf_invalid_rotation",
            "pdf_rotation_ocr_failed",
            "pdf_runtime_mismatch",
            "pdf_processing_failed",
            "pdf_time_limit",
            "pdf_memory_limit",
        }:
            code = "pdf_strict_unavailable"
        raise PdfReviewError(code) from None
