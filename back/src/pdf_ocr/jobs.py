"""Worker adapter for fenced PDF jobs and private per-attempt artifacts."""

import os
import re
import tempfile
import zipfile
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path

from src.jobs.dependencies import job_repository
from src.jobs.models import JobPhase  # noqa: TC001 - callable contract is shared at runtime
from src.jobs.operations import JobExecutionError
from src.jobs.storage import ArtifactStore  # noqa: TC001 - shared runtime protocol

from .client import run
from .limits import PdfReviewError
from .wire import MAX_RESPONSE

_RESULT = re.compile(
    r"(?:review\.json|page-[0-9]{4}\.png|source\.pdf|masked\.pdf|keys\.yaml|restored\.pdf|recognized\.docx|recognized\.xlsx|handoff\.json|helper\.json)\Z"
)


def _temporary(root: Path) -> Path:
    descriptor, name = tempfile.mkstemp(prefix=".dm-pdf-", dir=root)
    os.close(descriptor)
    Path(name).unlink()
    return Path(name)


def execute(
    store: ArtifactStore,
    job_id: str,
    *,
    progress: Callable[[JobPhase, int], None],
    checkpoint: Callable[[], None],
) -> dict[str, Path]:
    request = store.path_for(job_id, "input")
    response = _temporary(store.root)
    outputs: dict[str, Path] = {}
    try:
        progress("detection", 25)
        from src.processing_profiles import load  # noqa: PLC0415

        job = job_repository().get(job_id)
        security = load((job.processing_policy or {}).get("processing_profile", "basic"))
        run(request, response, checkpoint=checkpoint, path=security.socket("pdf"))
        checkpoint()
        with zipfile.ZipFile(response) as archive:
            entries = archive.infolist()
            names = [entry.filename for entry in entries]
            if not entries or len(entries) > 43 or len(names) != len(set(names)):
                msg = "pdf_processing_failed"
                raise PdfReviewError(msg)  # noqa: TRY301
            total = 0
            for entry in entries:
                if not _RESULT.fullmatch(entry.filename) or entry.is_dir() or entry.flag_bits & 1:
                    msg = "pdf_processing_failed"
                    raise PdfReviewError(msg)  # noqa: TRY301
                target = _temporary(store.root)
                outputs[entry.filename] = target
                written = 0
                with archive.open(entry) as source, target.open("xb") as destination:
                    while chunk := source.read(256 * 1024):
                        checkpoint()
                        written += len(chunk)
                        total += len(chunk)
                        if written > entry.file_size or total > MAX_RESPONSE:
                            msg = "pdf_artifact_limit"
                            raise PdfReviewError(msg)  # noqa: TRY301
                        destination.write(chunk)
                if written != entry.file_size:
                    msg = "pdf_processing_failed"
                    raise PdfReviewError(msg)  # noqa: TRY301
        progress("archive", 95)
        return outputs  # noqa: TRY300
    except PdfReviewError as error:
        for path in outputs.values():
            path.unlink(missing_ok=True)
        raise JobExecutionError(error.code, retryable=error.code == "pdf_runner_unavailable") from error
    except Exception:
        for path in outputs.values():
            with suppress(OSError):
                path.unlink()
        raise
    finally:
        with suppress(OSError):
            response.unlink(missing_ok=True)
