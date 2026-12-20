"""One confined PDF operation; all files are private and short-lived."""

# Native imports are delayed until after the child enters its isolation boundary.
# ruff: noqa: PLC0415

import json
import os
import re
import secrets
import signal
import subprocess
import sys
import zipfile
from pathlib import Path

from src.office.isolation import IsolationUnavailableError, confine

_INPUT = re.compile(
    r"(?:source\.pdf|masked\.pdf|keys\.yaml|review\.json|request\.json|options\.json|"
    r"page-[0-9]{4}\.png|config/(?:labels\.yaml|review_types\.yaml|exceptions\.yaml|"
    r"exceptions\.example\.yaml|lexicons/[a-zA-Z0-9_-]+\.yaml))\Z"
)
_PAGE = re.compile(r"page-[0-9]{4}\.png\Z")
_MAX = 160 * 1024**2


def _extract(workspace: Path) -> None:
    total = 0
    with zipfile.ZipFile(workspace / "request.zip") as archive:
        entries = archive.infolist()
        names = [entry.filename for entry in entries]
        if not entries or len(entries) > 100 or len(names) != len(set(names)):
            raise ValueError
        for entry in entries:
            if not _INPUT.fullmatch(entry.filename) or entry.is_dir() or entry.flag_bits & 1:
                raise ValueError
            if entry.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED} or entry.file_size > _MAX:
                raise ValueError
            target = workspace / entry.filename
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            written = 0
            with archive.open(entry) as source, target.open("xb") as destination:
                while chunk := source.read(65536):
                    written += len(chunk)
                    total += len(chunk)
                    if written > entry.file_size or total > _MAX:
                        raise ValueError
                    destination.write(chunk)
            if written != entry.file_size:
                raise ValueError


def _result(workspace: Path, names: list[str], *, folder: Path | None = None) -> None:
    root = folder or workspace
    total = 0
    with zipfile.ZipFile(workspace / "result.zip", "x", zipfile.ZIP_STORED, allowZip64=True) as archive:
        for name in names:
            if not (
                name
                in {
                    "review.json",
                    "masked.pdf",
                    "keys.yaml",
                    "restored.pdf",
                    "recognized.docx",
                    "recognized.xlsx",
                    "handoff.json",
                    "helper.json",
                    "source.pdf",
                }
                or _PAGE.fullmatch(name)
            ):
                raise ValueError
            path = root / name
            if path.is_symlink() or not path.is_file():
                raise ValueError
            total += path.stat().st_size
            if total > _MAX:
                raise ValueError
            archive.write(path, name)


def main() -> None:
    os.umask(0o077)
    workspace = Path.cwd()
    getattr(signal, "alarm")(900)  # noqa: B009
    try:
        confine(
            workspace,
            [
                Path("/usr"),
                Path("/lib"),
                Path("/lib64"),
                Path("/etc/ld.so.cache"),
                Path("/etc/fonts"),
                Path("/proc/self"),
                Path("/app/src"),
                Path("/app/config/ocr"),
                Path(sys.prefix),
            ],
            read_directories=[Path("/app")],
            memory=2 * 1024**3,
            cpu=600,
            file_bytes=_MAX,
        )
    except IsolationUnavailableError:
        raise SystemExit(78) from None
    try:
        from .runtime import digest, fingerprint

        if sys.argv[-1] == "probe":
            import pypdfium2  # noqa: F401 - load the native parser inside confinement

            result = subprocess.run(["tesseract", "--list-langs"], capture_output=True, timeout=15, check=True)  # noqa: S607
            if b"rus" not in result.stdout or b"eng" not in result.stdout:
                raise ValueError  # noqa: TRY301
            (workspace / "probe").write_text(fingerprint(), encoding="ascii")
            return
        _extract(workspace)
        os.environ["MASKING_CONFIG_DIR"] = str(workspace / "config")
        # A non-networked parser has no application credentials. Its settings
        # object receives an ephemeral value that cannot authenticate to the app.
        os.environ["AUTH_SECRET"] = secrets.token_hex(32)
        options = json.loads((workspace / "options.json").read_bytes())
        settings = options.get("detector_settings", {})
        if not isinstance(settings, dict):
            raise ValueError  # noqa: TRY004, TRY301
        for field in (
            "MASKING_RULESET_VERSION",
            "DETECTION_MIN_CHARS",
            "DETECTION_CHUNK_CHARS",
            "DETECTION_OVERLAP_CHARS",
            "DETECTION_MAX_WINDOW_CHARS",
        ):
            value = settings.get(field)
            if type(value) is not int or not 1 <= value <= 1_000_000:
                raise ValueError  # noqa: TRY301
            os.environ[field] = str(value)
        action = options.get("action")
        from .limits import MAX_PAGES, PdfReviewError

        if action != "restore" and options.get("runtime_digest") != digest():
            msg = "pdf_runtime_mismatch"
            raise PdfReviewError(msg)  # noqa: TRY301

        if action == "mask_analyze":
            from src.masking.profiles import checked_snapshot

            from .service import analyze

            profile = checked_snapshot(options["profile_snapshot"], "pdf")
            analyze(
                workspace / "source.pdf",
                workspace,
                include_amounts="amount" in profile.attribute_ids,
                selected_types=tuple(profile.attribute_ids),
                profile_snapshot=profile.model_dump(),
                runtime_digest=options["runtime_digest"],
                progress=lambda _: None,
            )
            names = [
                "review.json",
                *(f"page-{n:04d}.png" for n in range(1, MAX_PAGES + 1) if (workspace / f"page-{n:04d}.png").is_file()),
            ]
            _result(workspace, names)
        elif action == "mask_export":
            from .service import export

            request = json.loads((workspace / "request.json").read_bytes())
            if options.get("reversible") is True:
                from .recovery import create

                create(workspace, request, workspace / "masked.pdf", workspace / "keys.yaml")
                _result(workspace, ["masked.pdf", "keys.yaml"])
            else:
                export(workspace, request, workspace / "masked.pdf")
                _result(workspace, ["masked.pdf"])
        elif action == "mask_rotate":
            from .service import rotate_review_page

            packed = workspace / "review.zip"
            with zipfile.ZipFile(packed, "w", zipfile.ZIP_STORED) as archive:
                for path in workspace.iterdir():
                    if path.name == "review.json" or _PAGE.fullmatch(path.name):
                        archive.write(path, path.name)
            target = workspace / "rotated"
            target.mkdir(mode=0o700)
            rotate_review_page(packed, target, options, lambda _: None)
            names = [
                "review.json",
                *(f"page-{n:04d}.png" for n in range(1, MAX_PAGES + 1) if (target / f"page-{n:04d}.png").is_file()),
            ]
            _result(workspace, names, folder=target)
        elif action == "convert_analyze":
            from src.pdf_to_docx.service import analyze

            analyze(workspace)
            names = [
                "review.json",
                "source.pdf",
                *(f"page-{n:04d}.png" for n in range(1, MAX_PAGES + 1) if (workspace / f"page-{n:04d}.png").is_file()),
            ]
            _result(workspace, names)
        elif action == "convert_rotate":
            from src.pdf_to_docx.corrections import rotate

            rotate(workspace, json.loads((workspace / "request.json").read_bytes()))
            names = [
                "review.json",
                "source.pdf",
                *(f"page-{n:04d}.png" for n in range(1, MAX_PAGES + 1) if (workspace / f"page-{n:04d}.png").is_file()),
            ]
            _result(workspace, names)
        elif action in {"convert_spelling", "convert_reocr"}:
            from src.pdf_to_docx.corrections import reocr, spelling

            request = json.loads((workspace / "request.json").read_bytes())
            result = spelling(workspace, request) if action == "convert_spelling" else reocr(workspace, request)
            (workspace / "helper.json").write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
            _result(workspace, ["helper.json"])
        elif action in {"convert_docx", "convert_xlsx"}:
            from src.pdf_to_docx.service import corrected_pages, create_docx

            request = json.loads((workspace / "request.json").read_bytes())
            if action == "convert_docx":
                (workspace / "recognized.docx").write_bytes(create_docx(workspace, request))
                _result(workspace, ["recognized.docx"])
            else:
                from src.pdf_to_docx.xlsx import create_xlsx, pending_money_hints

                content = create_xlsx(workspace, request)
                (workspace / "recognized.xlsx").write_bytes(content)
                (workspace / "handoff.json").write_text(
                    json.dumps(pending_money_hints(content, corrected_pages(workspace, request)), ensure_ascii=False),
                    encoding="utf-8",
                )
                _result(workspace, ["recognized.xlsx", "handoff.json"])
        elif action == "restore":
            from .recovery import restore

            restore(workspace / "masked.pdf", workspace / "keys.yaml", workspace / "restored.pdf")
            _result(workspace, ["restored.pdf"])
        else:
            msg = "pdf_invalid_action"
            raise ValueError(msg)  # noqa: TRY301
    except Exception as error:  # noqa: BLE001 - never disclose parser messages or document content
        code = (
            error.code
            if "PdfReviewError" in locals() and isinstance(error, PdfReviewError)
            else "pdf_processing_failed"
        )
        if not isinstance(code, str) or not re.fullmatch(r"pdf_[a-z0-9_]{1,60}", code):
            code = "pdf_processing_failed"
        (workspace / "failure").write_text(code, encoding="ascii")
        raise SystemExit(1) from None
