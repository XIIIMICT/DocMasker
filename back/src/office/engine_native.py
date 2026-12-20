"""One Office review or confirmation inside a credential-free sandbox."""

# Native imports happen inside the confined child and only for the chosen operation.
# ruff: noqa: PLC0415

import json
import mimetypes
import os
import re
import secrets
import sys
import zipfile
from pathlib import Path

from src.office.isolation import IsolationUnavailableError, confine

_LIMIT = 40 * 1024**2
_TOTAL = 160 * 1024**2
_INPUT = re.compile(
    r"(?:source|original|capsule|handoff\.json|analysis\.json|decisions\.json|options\.json|config/(?:labels\.yaml|review_types\.yaml|exceptions\.yaml|exceptions\.example\.yaml|lexicons/[a-zA-Z0-9_-]+\.yaml))\Z"
)
_OUTPUT = {
    "normalized.docx",
    "normalized.xlsx",
    "analysis.json",
    "result.docx",
    "result.xlsx",
    "result.json",
    "keys.yaml",
    "binding.json",
    "original.docx",
    "original.xlsx",
    "original.xlsm",
    "original.rtf",
}
_ERRORS = {
    "invalid_document",
    "unsupported_document",
    "unsupported_workbook",
    "format_mismatch",
    "unreviewable_content",
    "pending_decisions",
    "no_matches_confirmation_required",
    "overlapping_masks",
    "formula_target",
    "accepted_value_remains",
    "native_unavailable",
    "invalid_decisions",
    "marker_collision",
    "unsupported_formula",
    "unsupported_content",
    "unsupported_word_field",
    "external_relationship",
    "docx_custom_xml",
    "unsupported_rtf",
    "conversion_failed",
    "conversion_mismatch",
    "rtf_active_content",
    "file_too_large",
    "invalid_configuration",
    "invalid_keys",
}


def _extract(root: Path) -> None:
    total = 0
    with zipfile.ZipFile(root / "request.zip") as archive:
        entries = archive.infolist()
        names = [entry.filename for entry in entries]
        if not entries or len(entries) > 100 or len(names) != len(set(names)):
            raise ValueError
        for entry in entries:
            if (
                not _INPUT.fullmatch(entry.filename)
                or entry.is_dir()
                or entry.flag_bits & 1
                or entry.file_size > _LIMIT
            ):
                raise ValueError
            if entry.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}:
                raise ValueError
            target = root / entry.filename
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            written = 0
            with archive.open(entry) as source, target.open("xb") as output:
                while chunk := source.read(256 * 1024):
                    written += len(chunk)
                    total += len(chunk)
                    if written > entry.file_size or total > _TOTAL:
                        raise ValueError
                    output.write(chunk)
            if written != entry.file_size:
                raise ValueError


def _result(root: Path, outputs: dict[str, bytes]) -> None:
    if (
        not outputs
        or any(
            name not in _OUTPUT
            and not re.fullmatch(r"batch-[0-9]{3}\.(?:docx|rtf|xlsx|xlsm)", name)
            and name != "batch-manifest.json"
            for name in outputs
        )
        or any(len(value) > _LIMIT for value in outputs.values())
    ):
        raise ValueError
    with zipfile.ZipFile(root / "result.zip", "x", zipfile.ZIP_STORED) as archive:
        for name, value in outputs.items():
            archive.writestr(name, value)


def _convert_rtf(source: bytes, root: Path) -> bytes:
    from src.masking.docx_validation import upload_limits, validate_docx_package
    from src.masking.rtf_input import scan_rtf_for_external_fields, validate_rtf_input
    from src.office.docx import normalize_docx
    from src.office.rtf import install_metadata, inventory, refuse_external_relationships, verify_conversion
    from src.office.rtf_native import _convert

    validate_rtf_input(source)
    scan = scan_rtf_for_external_fields(source)
    if not scan.complete or scan.findings:
        from src.office.errors import OfficeContentError

        msg = "rtf_active_content"
        raise OfficeContentError(msg)
    expected = inventory(source)
    directory = root / "conversion"
    directory.mkdir(mode=0o700)
    converted = _convert(source, directory)
    validate_docx_package(converted, upload_limits())
    refuse_external_relationships(converted)
    normalized = normalize_docx(install_metadata(converted, expected.metadata), strip_unbound_xml=False)
    verify_conversion(expected, normalized)
    return normalized


def _execute(root: Path, options: dict) -> dict[str, bytes]:
    from src.masking.profiles import checked_snapshot
    from src.masking.review_types import analysis_context
    from src.office.errors import OfficeContentError
    from src.office.recovery import seal_pair
    from src.office.storage import digest
    from src.office.version import engine_version

    kind, action = options.get("kind"), options.get("action")
    if kind == "zip" and action == "inventory":
        from src.office.batch import _inventory, _verify

        outputs: dict[str, bytes] = {}
        with zipfile.ZipFile(root / "source") as archive:
            entries = _inventory(archive)
            _verify(archive, entries)
            infos = archive.infolist()
            manifest = []
            for entry in entries:
                manifest.append({"index": entry.index, "name": entry.name, "kind": entry.kind, "size": entry.size})
                if entry.kind:
                    with archive.open(infos[entry.index]) as stream:
                        payload = stream.read(entry.size + 1)
                    if len(payload) != entry.size:
                        raise ValueError
                    outputs[f"batch-{entry.index:03d}.{entry.kind}"] = payload
        outputs["batch-manifest.json"] = json.dumps(manifest, ensure_ascii=False).encode()
        return outputs
    if kind == "text" and action in {"mask", "unmask"}:
        from src.masking.schemas import MaskRequest, MaskResponse, UnmaskRequest, UnmaskResponse
        from src.masking.service import mask_document, mask_stats, unmask_document

        text = (root / "source").read_bytes().decode("utf-8")
        profile = options.get("processing_profile")
        if profile not in {"enhanced", "strict"}:
            raise ValueError
        if action == "mask":
            request = MaskRequest(text=text, profile_snapshot=options.get("profile"), processing_profile=profile)
            masked, entities, keys = mask_document(request)
            response = MaskResponse(
                text=masked,
                stats=mask_stats(entities),
                keys=keys.to_yaml(),
                profile_snapshot=request.profile_snapshot,
                processing_profile=profile,
            )
        else:
            keys = (root / "capsule").read_text(encoding="utf-8")
            response = UnmaskResponse(
                text=unmask_document(UnmaskRequest(text=text, keys=keys, processing_profile=profile))
            )
        return {"result.json": response.model_dump_json(exclude_none=True).encode()}
    if kind == "portable" and action == "restore":
        from src.office.recovery import restore_original

        original, extension = restore_original((root / "source").read_bytes(), (root / "capsule").read_bytes())
        return {f"original.{extension}": original}
    if kind not in {"docx", "rtf", "xlsx", "xlsm"} or action not in {"review", "confirm"}:
        raise ValueError
    fmt = "xlsx" if kind in {"xlsx", "xlsm"} else "docx"
    selection = checked_snapshot(options["profile"], fmt)
    labels = list(selection.attribute_ids)
    source = (root / "source").read_bytes()
    if digest(source) != options["source_digest"] or options["engine"] != engine_version():
        raise ValueError
    handoff_path = root / "handoff.json"
    manual = None
    handoff_digest = None
    if handoff_path.is_file():
        handoff_data = handoff_path.read_bytes()
        handoff = json.loads(handoff_data)
        if (
            kind != "xlsx"
            or handoff.get("source_sha256") != digest(source)
            or not isinstance(handoff.get("manual"), list)
            or len(handoff["manual"]) > 1000
        ):
            raise ValueError
        manual = handoff["manual"]
        handoff_digest = digest(handoff_data)
    encode = lambda value: json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()  # noqa: E731
    if action == "review":
        if fmt == "xlsx":
            from src.office import xlsx

            normalized = xlsx.inspect(source, expected_kind=kind)["source"]
            review = xlsx.review(normalized, labels, manual)
            extension = "xlsx"
        else:
            from src.office import docx
            from src.office.rtf_wire import CONVERTER_VERSION

            normalized = (
                _convert_rtf(source, root) if kind == "rtf" else docx.normalize_docx(source, strip_unbound_xml=True)
            )
            review = docx.review(normalized, labels, allow_page_fields=True)
            review["converter"] = CONVERTER_VERSION if kind == "rtf" else "docx-safe-v1"
            extension = "docx"
        review["analysis"] = analysis_context(normalized, fmt, labels, selection.model_dump())
        review["engine"] = engine_version()
        if handoff_digest:
            review["handoff_sha256"] = handoff_digest
        return {f"normalized.{extension}": normalized, "analysis.json": encode(review)}
    review = json.loads((root / "analysis.json").read_bytes())
    if (
        review["analysis"] != analysis_context(source, fmt, labels, selection.model_dump())
        or review.get("handoff_sha256") != handoff_digest
    ):
        raise ValueError
    decisions = json.loads((root / "decisions.json").read_bytes())
    if not isinstance(decisions, list):
        raise ValueError  # noqa: TRY004
    if fmt == "xlsx":
        from src.office import xlsx

        output, _, binding = xlsx.confirm(
            source, decisions, labels, allow_no_matches=options["allow_no_matches"], manual=manual
        )
        extension = "xlsx"
    else:
        from src.office import docx

        output, _, binding = docx.confirm(
            source,
            decisions,
            labels,
            allow_no_matches=options["allow_no_matches"],
            converter=options["converter"],
            allow_page_fields=True,
        )
        extension = "docx"
    original = (root / "original").read_bytes()
    if digest(original) != options["original_digest"]:
        raise ValueError
    expected = {
        "source_sha256": options["source_digest"],
        "decisions_sha256": options["decisions_digest"],
        "result_sha256": digest(output),
        "engine": options["engine"],
        "converter": options["converter"],
    }
    if binding != expected:
        msg = "invalid_configuration"
        raise OfficeContentError(msg)
    return {
        f"result.{extension}": output,
        "keys.yaml": seal_pair(original, output, kind),
        "binding.json": encode(binding),
    }


def main() -> None:
    os.umask(0o077)
    workspace = Path.cwd()
    try:
        confine(
            workspace,
            [
                Path("/usr"),
                Path("/lib"),
                Path("/lib64"),
                Path("/etc/ld.so.cache"),
                Path("/etc/fonts"),
                Path("/opt/libreoffice26.8"),
                Path("/proc/self"),
                Path("/app/src"),
                Path(sys.prefix),
            ],
            read_directories=[Path("/app")],
            memory=2 * 1024**3,
            cpu=120,
            file_bytes=_TOTAL,
        )
    except IsolationUnavailableError:
        raise SystemExit(78) from None
    try:
        mimetypes.knownfiles = []
        mimetypes.init(files=[])
        from src.office.engine_fingerprint import fingerprint

        if sys.argv[-1] == "probe":
            from src.office.rtf_native import _convert

            _convert(rb"{\rtf1\ansi\ansicpg1251 DocMasker\par}", workspace)
            (workspace / "probe").write_text(fingerprint(), encoding="ascii")
            os._exit(0)
        _extract(workspace)
        os.environ["MASKING_CONFIG_DIR"] = str(workspace / "config")
        os.environ["AUTH_SECRET"] = secrets.token_hex(32)
        options = json.loads((workspace / "options.json").read_bytes())
        settings = options.get("detector_settings", {})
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
        _result(workspace, _execute(workspace, options))
        if options.get("kind") == "rtf" and options.get("action") == "review":
            os._exit(0)
    except Exception as error:  # noqa: BLE001 - never disclose parser messages or input
        from src.office.errors import OfficeContentError
        from src.office.recovery import RecoveryError

        code = (
            "invalid_keys"
            if isinstance(error, RecoveryError)
            else str(error)
            if isinstance(error, OfficeContentError) and str(error) in _ERRORS
            else "invalid_document"
        )
        (workspace / "failure").write_text("pdf_" + code, encoding="ascii")
        raise SystemExit(1) from None
