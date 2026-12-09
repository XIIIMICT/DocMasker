"""Converter adapter for the existing fenced worker, without a new scheduler."""

import shutil
from collections.abc import Callable
from pathlib import Path

from src.jobs.operations import JobExecutionError
from src.pdf_ocr.limits import MAX_ARTIFACT_BYTES, MAX_UPLOAD_BYTES, PdfReviewError
from src.private_workspace import private_workspace
lazy from src.jobs.models import JobPhase
lazy from src.jobs.storage import ArtifactStore

from .runner import run


def execute(
    store: ArtifactStore, job_id: str, *, progress: Callable[[JobPhase, int], None], checkpoint: Callable[[], None]
) -> dict[str, bytes]:
    checkpoint()
    progress("validation", 5)
    source = store.path_for(job_id, "input")
    if source.stat().st_size > MAX_UPLOAD_BYTES:
        msg = "pdf_upload_limit"
        raise JobExecutionError(msg)
    with private_workspace(source.parent, ".pdf-docx-review-") as temp:
        folder = Path(temp)
        folder.chmod(0o700)
        shutil.copyfile(source, folder / "source.pdf")
        (folder / "options.json").write_bytes(store.read(job_id, "keys"))
        try:
            run("analyze", folder, progress=lambda value: progress("detection", value), checkpoint=checkpoint)
        except PdfReviewError as error:
            raise JobExecutionError(error.code, retryable=error.code == "pdf_busy") from error
        files = [p for p in folder.iterdir() if p.name == "review.json" or p.name.endswith(".png")]
        if sum(p.stat().st_size for p in files) > MAX_ARTIFACT_BYTES:
            msg = "pdf_artifact_limit"
            raise JobExecutionError(msg)
        checkpoint()
        progress("archive", 95)
        return {p.name: p.read_bytes() for p in files}
