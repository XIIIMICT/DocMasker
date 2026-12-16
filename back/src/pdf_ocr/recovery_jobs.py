"""PDF recovery adapters; parsing runs only in the existing monitored child."""

import io
import json
import zipfile
from collections.abc import Callable
from pathlib import Path

from src.jobs.models import JobPhase
from src.jobs.operations import JobExecutionError
from src.jobs.storage import ArtifactStore
from src.private_workspace import private_workspace
from src.processing_profiles import ProcessingPolicy

from .isolated import run
from .limits import MAX_ARTIFACT_BYTES, PdfReviewError


def unpack(data: bytes, folder: Path, *, review: bool = False) -> None:
    """Strict flat inventory and bounded actual reads; never extract paths."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            infos = archive.infolist()
            names = [i.filename for i in infos]
            allowed = (
                {"review.json", *(f"page-{n:04d}.png" for n in range(1, 41))} if review else {"masked.pdf", "keys.yaml"}
            )
            if (
                not infos
                or len(names) != len(set(names))
                or not set(names) <= allowed
                or (not review and set(names) != allowed)
                or sum(i.file_size for i in infos) > MAX_ARTIFACT_BYTES
            ):
                msg = "pdf_invalid_keys"
                raise PdfReviewError(msg)
            total = 0
            for info in infos:
                if info.flag_bits & 1 or info.is_dir():
                    msg = "pdf_invalid_keys"
                    raise PdfReviewError(msg)
                with archive.open(info) as source, (folder / info.filename).open("xb") as target:
                    while chunk := source.read(65536):
                        total += len(chunk)
                        if total > MAX_ARTIFACT_BYTES:
                            msg = "pdf_recovery_limit"
                            raise PdfReviewError(msg)
                        target.write(chunk)
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError, OSError) as error:
        msg = "pdf_invalid_keys"
        raise PdfReviewError(msg) from error


def execute(
    store: ArtifactStore,
    job_id: str,
    *,
    progress: Callable[[JobPhase, int], None],
    checkpoint: Callable[[], None],
    policy: ProcessingPolicy | None = None,
) -> dict[str, bytes]:
    checkpoint()
    kind = store.read(job_id, "kind").decode("ascii")
    source = store.path_for(job_id, "input")
    if source.stat().st_size > MAX_ARTIFACT_BYTES:
        msg = "pdf_recovery_limit"
        raise JobExecutionError(msg)
    with private_workspace(source.parent, ".pdf-export-") as temp:
        folder = Path(temp)
        # Input parsing and archive inflation are deliberately deferred to child.
        options = store.read(job_id, "keys")
        if len(options) > 16 * 1024**2:
            msg = "pdf_recovery_limit"
            raise JobExecutionError(msg)
        action = kind
        if kind == "apply_pdf" and json.loads(options).get("output_mode") == "irreversible":
            action = "export_archive"
        (folder / "request.json").write_bytes(options)
        progress("validation", 10)
        try:
            run(action, folder, source=source, checkpoint=checkpoint, policy=policy)
        except PdfReviewError as error:
            raise JobExecutionError(error.code, retryable=error.code == "pdf_busy") from error
        checkpoint()
        progress("archive", 95)
        if action == "export_archive":
            names = ("masked.pdf",)
        elif action == "apply_pdf":
            names = ("masked.pdf", "keys.yaml")
        else:
            names = ("restored.pdf",)
        if sum((folder / name).stat().st_size for name in names) > MAX_ARTIFACT_BYTES:
            msg = "pdf_recovery_limit"
            raise JobExecutionError(msg)
        return {name: (folder / name).read_bytes() for name in names}
