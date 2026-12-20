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
from src.jobs.physical import pdf_spool_lock
from src.pdf_ocr.local_monitor import monitored
from src.processing_profiles import ProcessingPolicy

from .limits import MAX_ARTIFACT_BYTES, MAX_JOB_SECONDS, MAX_RSS_BYTES, PdfReviewError


def run(
    action: str,
    folder: Path,
    *,
    source: Path | None = None,
    progress: Callable[[int], None] | None = None,
    checkpoint: Callable[[], None] | None = None,
    policy: ProcessingPolicy | None = None,
) -> None:
    lock_path = folder.parent / ".pdf-processing.lock"
    with lock_path.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            msg = "pdf_busy"
            raise PdfReviewError(msg) from None
        # Restoration has only the original YAML/ZIP, never a trusted profile.
        # With the optional overlay all PDF restores use the single-use worker.
        single_use = action == "restore_pdf" and bool(get_settings().strict_pdf_socket)
        if action in {"analyze", "export", "export_archive", "apply_pdf"}:
            options = folder / ("options.json" if action == "analyze" else "request.json")
            single_use = json.loads(options.read_bytes()).get("strict") is True
        if single_use or policy is not None:
            from .strict import process as isolated_pdf  # noqa: PLC0415

            with pdf_spool_lock.set(lock.fileno()):
                isolated_pdf(action, folder, source, progress, checkpoint, **({"policy": policy} if policy else {}))
            return
        settings = get_settings()
        if settings.parallel_processing_enabled:
            from src.jobs.capacity import native_operation  # noqa: PLC0415

            admission = native_operation(settings, "pdf", "legacy")
        else:
            admission = contextlib.nullcontext(None)
        argv = [sys.executable, "-m", "src.pdf_ocr.isolated", action, str(folder), str(source or folder)]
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
    from .runtime import digest as runtime_digest  # noqa: PLC0415 - verify the actual processing environment
    from .service import analyze, export, rotate_review_page  # noqa: PLC0415 - PDFium loads only in the bounded child

    os.umask(0o077)
    signal.alarm(MAX_JOB_SECONDS)
    action, folder_arg, source_arg = sys.argv[1:]
    folder = Path(folder_arg)

    def report_progress(value: int) -> None:
        (folder / "progress").write_text(str(value))

    try:
        if action == "analyze":
            options = json.loads((folder / "options.json").read_bytes())
            if options.get("runtime_digest") and options["runtime_digest"] != runtime_digest():
                msg = "pdf_runtime_mismatch"
                raise PdfReviewError(msg)  # noqa: TRY301 - classified child exit boundary
            if "rotation" in options:
                rotate_review_page(Path(source_arg), folder, options, report_progress)
                return
            analyze(
                Path(source_arg),
                folder,
                include_amounts=options["include_amounts"],
                progress=report_progress,
                runtime_digest=options.get("runtime_digest", ""),
                selected_types=tuple(options["selected_types"]) if options.get("selected_types") is not None else None,
                profile_snapshot=options.get("profile_snapshot"),
            )
        elif action == "export":
            export(folder, json.loads((folder / "request.json").read_bytes()), folder / "masked.pdf")
        elif action == "export_archive":
            from .recovery import bounded  # noqa: PLC0415 - child-only archive parsing
            from .recovery_jobs import unpack  # noqa: PLC0415

            unpack(bounded(Path(source_arg)), folder, review=True)
            export(folder, json.loads((folder / "request.json").read_bytes()), folder / "masked.pdf")
        elif action in ("apply_pdf", "restore_pdf"):
            from .recovery import bounded, create, restore  # noqa: PLC0415 - load parsers only inside monitored child
            from .recovery_jobs import unpack  # noqa: PLC0415 - child-only archive parsing

            if action == "apply_pdf":
                unpack(bounded(Path(source_arg)), folder, review=True)
                create(
                    folder,
                    json.loads((folder / "request.json").read_bytes()),
                    folder / "masked.pdf",
                    folder / "keys.yaml",
                )
            else:
                options = (folder / "request.json").read_bytes()
                if options == b"archive":
                    unpack(bounded(Path(source_arg)), folder)
                else:
                    (folder / "masked.pdf").write_bytes(bounded(Path(source_arg)))
                    (folder / "keys.yaml").write_bytes(options)
                restore(folder / "masked.pdf", folder / "keys.yaml", folder / "restored.pdf")
        else:
            msg = "pdf_invalid_action"
            raise PdfReviewError(msg)  # noqa: TRY301 - classified child exit boundary
    except Exception as error:  # noqa: BLE001 - native errors are classified without logging document content
        fallback = "pdf_invalid_keys" if action in ("apply_pdf", "restore_pdf") else "pdf_processing_failed"
        (folder / "failure").write_text(error.code if isinstance(error, PdfReviewError) else fallback)
        sys.exit(1)


if __name__ == "__main__":
    _main()
