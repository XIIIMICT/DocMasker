"""One bounded native processing tree, shared by OCR and raster export."""

import contextlib
import fcntl
import json
import os
import signal
import subprocess  # noqa: F401 - existing test instrumentation shares the process module
import sys
import time
from collections.abc import Callable
from pathlib import Path

import psutil

from src.config import get_settings
from src.pdf_ocr.limits import MAX_ARTIFACT_BYTES, MAX_JOB_SECONDS, MAX_RSS_BYTES, PdfReviewError
from src.pdf_ocr.local_monitor import monitored


def run(
    action: str,
    folder: Path,
    *,
    source: Path | None = None,
    progress: Callable[[int], None] | None = None,
    checkpoint: Callable[[], None] | None = None,
) -> None:
    lock_path = folder.parent / ".pdf-processing.lock"
    with lock_path.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            msg = "pdf_busy"
            raise PdfReviewError(msg) from None
        settings = get_settings()
        if settings.parallel_processing_enabled:
            from src.jobs.capacity import native_operation  # noqa: PLC0415

            admission = native_operation(settings, "pdf", "legacy")
        else:
            admission = contextlib.nullcontext(None)
        argv = [sys.executable, "-m", "src.pdf_to_docx.runner", action, str(folder), str(source or folder)]
        with admission as guard, monitored(argv, folder, guard, lock.fileno()) as process:
            started = time.monotonic()
            while process.poll() is None:
                if checkpoint:
                    checkpoint()
                if time.monotonic() - started > MAX_JOB_SECONDS:
                    msg = "pdf_time_limit"
                    raise PdfReviewError(msg) from None
                try:
                    parent = psutil.Process(process.pid)
                    rss = sum(p.memory_info().rss for p in [parent, *parent.children(recursive=True)] if p.is_running())
                    if rss > MAX_RSS_BYTES:
                        msg = "pdf_memory_limit"
                        raise PdfReviewError(msg) from None
                except psutil.Error:
                    pass
                if progress and (folder / "progress").exists():
                    with contextlib.suppress(ValueError):
                        progress(int((folder / "progress").read_text()))
                time.sleep(0.1)
            if process.returncode != 0:
                code = (folder / "failure").read_text() if (folder / "failure").exists() else "pdf_processing_failed"
                if not code.startswith("pdf_") or len(code) > 64:
                    code = "pdf_processing_failed"
                raise PdfReviewError(code)
            if sum(p.stat().st_size for p in folder.iterdir() if p.is_file()) > MAX_ARTIFACT_BYTES * 2:
                msg = "pdf_artifact_limit"
                raise PdfReviewError(msg) from None


def _main() -> None:
    from .service import analyze, create_docx  # noqa: PLC0415 - PDFium belongs only in bounded child

    os.umask(0o077)
    signal.alarm(MAX_JOB_SECONDS)
    action, folder_arg, _source_arg = sys.argv[1:]
    folder = Path(folder_arg)
    try:
        if action == "analyze":
            analyze(folder)
        elif action == "export":
            data = create_docx(folder, json.loads((folder / "request.json").read_bytes()))
            (folder / "recognized.docx").write_bytes(data)
        elif action == "xlsx":
            from .service import corrected_pages  # noqa: PLC0415 - shared source-bound validator
            from .xlsx import create_xlsx, pending_money_hints  # noqa: PLC0415 - bounded child only

            request = json.loads((folder / "request.json").read_bytes())
            data = create_xlsx(folder, request)
            (folder / "recognized.xlsx").write_bytes(data)
            context = pending_money_hints(data, corrected_pages(folder, request))
            (folder / "handoff.json").write_text(json.dumps(context, ensure_ascii=False))
        else:
            msg = "pdf_invalid_action"
            raise PdfReviewError(msg)  # noqa: TRY301 - classified child failure
    except Exception as error:  # noqa: BLE001 - safe fixed failure only
        (folder / "failure").write_text(error.code if isinstance(error, PdfReviewError) else "pdf_processing_failed")
        sys.exit(1)


if __name__ == "__main__":
    _main()
