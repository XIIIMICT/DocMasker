"""One fixed parser action inside an already established OS sandbox."""

from __future__ import annotations

import json
import mimetypes
import os
from pathlib import Path

SAFE_CODES = frozenset(
    {
        "unsupported_content",
        "unsupported_word_field",
        "docx_custom_xml",
        "external_relationship",
        "unreviewable_content",
        "accepted_value_remains",
        "pending_decisions",
        "no_matches_confirmation_required",
        "unsupported_workbook",
        "unsupported_formula",
        "formula_target",
        "xlsm_disabled",
        "unnormalized_workbook",
        "unsupported_rtf",
        "rtf_opaque_payload",
        "rtf_active_content",
        "rtf_settings_text",
        "converter_unavailable",
        "converter_version",
        "conversion_failed",
        "conversion_mismatch",
        "batch_archive_too_large",
        "batch_entry_count",
        "duplicate_batch_path",
        "invalid_batch_member",
        "invalid_batch_path",
        "batch_member_too_large",
        "batch_expanded_too_large",
        "nested_batch_archive",
        "invalid_batch_archive",
        "invalid_keys",
    }
)


def _restore_package(workspace: Path) -> None:
    from src.office.recovery_batch import BatchRecoveryError, restore_batch  # noqa: PLC0415

    events: list[tuple[str, int]] = []

    def report(number: str, step: int) -> None:
        events.append((number, step))
        target = workspace / "batch-progress.json"
        temporary = target.with_suffix(".tmp")
        temporary.write_text(json.dumps(events))
        temporary.replace(target)

    try:
        result = restore_batch((workspace / "input").read_bytes(), None, report)
    except BatchRecoveryError as error:
        (workspace / "batch-error.json").write_text(json.dumps({"number": error.number, "reason": error.reason}))
    else:
        (workspace / "restored").write_bytes(result)


def main() -> None:
    workspace = Path.cwd()
    # openpyxl initializes mimetypes during import. Use the standard-library
    # built-ins only; host MIME configuration is outside the parser sandbox
    # and must neither be read nor influence admitted document types.
    mimetypes.knownfiles = []
    mimetypes.init(files=[])
    request = {}
    try:
        request = json.loads((workspace / "request.json").read_bytes())
        if not isinstance(request, dict):
            request = {}
            raise TypeError  # noqa: TRY301 - fixed protocol type refusal
        if request["kind"] == "pdf":
            import sys  # noqa: PLC0415

            from src.pdf_ocr.isolated import _main  # noqa: PLC0415

            folder = workspace / "pdf"
            sys.argv = ["pdf", request["action"], str(folder), str(workspace / "input")]
            try:
                _main()
            except SystemExit:
                code = (folder / "failure").read_text()
                (workspace / "response.json").write_text(json.dumps({"ok": False, "code": code}))
                return
            (workspace / "response.json").write_text('{"ok":true}')
            return
        if (
            request["kind"] == "txt"
            and request["action"] in ("mask", "unmask")
            and (request.get("strict") is True or request.get("processing_profile") == "enhanced")
        ):
            from src.masking.schemas import MaskRequest, MaskResponse, UnmaskRequest, UnmaskResponse  # noqa: PLC0415
            from src.masking.service import mask_document, mask_stats, unmask_document  # noqa: PLC0415

            text = (workspace / "input").read_bytes().decode("utf-8")
            if request["action"] == "mask":
                masked, entities, keys = mask_document(MaskRequest(text=text))
                payload = MaskResponse(text=masked, stats=mask_stats(entities), keys=keys.to_yaml())
            else:
                keys_text = (workspace / "keys").read_text()
                payload = UnmaskResponse(text=unmask_document(UnmaskRequest(text=text, keys=keys_text)))
            (workspace / "result.json").write_text(payload.model_dump_json())
            (workspace / "response.json").write_text('{"ok":true}')
            return
        if request["kind"] == "zip" and request["action"] == "restore_batch":
            _restore_package(workspace)
            (workspace / "response.json").write_text('{"ok":true}')
            return
        if request["kind"] == "portable" and request["action"] == "restore_original":
            from src.office.recovery import restore_original  # noqa: PLC0415

            try:
                data, extension = restore_original(
                    (workspace / "input").read_bytes(), (workspace / "keys").read_bytes()
                )
            except ValueError:
                (workspace / "response.json").write_text('{"ok":false,"code":"invalid_keys"}')
            else:
                (workspace / "restored").write_bytes(data)
                (workspace / "extension").write_text(extension)
                (workspace / "response.json").write_text('{"ok":true}')
            return
        if request["kind"] == "zip" and request["action"] == "batch":
            from src.office.batch import extract  # noqa: PLC0415 - untrusted archive parsing stays confined

            extract(
                workspace / "input",
                workspace,
                rtf_enabled=request.get("rtf_enabled") is True,
                xlsm_enabled=request.get("xlsm_enabled") is True,
            )
            (workspace / "response.json").write_text('{"ok":true}')
            return
        if request["kind"] not in {"docx", "rtf", "xlsx", "xlsm"} or request["action"] not in {"review", "confirm"}:
            raise ValueError  # noqa: TRY301 - fixed protocol refusal
        from src.office.docx import confirm, normalize_docx, review  # noqa: PLC0415 - load the parser only inside the confined child

        raw = (workspace / "input").read_bytes()
        kind = request["kind"]
        if request["action"] == "review" and kind in {"docx", "xlsx", "xlsm"}:
            import io  # noqa: PLC0415 - package inspection stays confined
            import zipfile  # noqa: PLC0415 - package inspection stays confined

            from src.masking.xlsm_input import classify_excel_package  # noqa: PLC0415

            if kind == "docx":
                with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                    if "xl/workbook.xml" in archive.namelist():
                        kind = classify_excel_package(raw, 25 * 1024**2)
            elif classify_excel_package(raw, 25 * 1024**2) != kind:
                from src.office.docx import reject  # noqa: PLC0415

                reject("invalid_document")
        if kind == "xlsm" and request.get("xlsm_enabled") is not True:
            from src.office.docx import reject  # noqa: PLC0415

            reject("xlsm_disabled")
        converter = "docx-safe-v1"
        if kind in {"xlsx", "xlsm"}:
            from src.masking.xlsm_input import normalize_xlsm_to_xlsx  # noqa: PLC0415
            from src.office.xlsx import confirm as confirm_xlsx  # noqa: PLC0415
            from src.office.xlsx import review as review_xlsx  # noqa: PLC0415

            source = (
                normalize_xlsm_to_xlsx(raw, 25 * 1024**2) if kind == "xlsm" and request["action"] == "review" else raw
            )
            converter = "xlsx-raw-v1"
        elif kind == "rtf":
            from src.office.rtf import VERSION, convert  # noqa: PLC0415 - converter only inside confined child

            converter = VERSION
            source = convert(raw, workspace) if request["action"] == "review" else raw
        else:
            source = normalize_docx(raw, strip_unbound_xml=True) if request["action"] == "review" else raw
        # Internal artifact names are fixed and opaque to callers; HTTP download
        # names and MIME/format follow the verified source kind, never a suffix.
        (workspace / "source.docx").write_bytes(source)
        (workspace / "phase.json").write_text('{"phase":"read"}')
        if request["action"] == "review":
            payload = (
                review_xlsx(source, request["selected_types"])
                if kind in {"xlsx", "xlsm"}
                else review(source, request["selected_types"], allow_page_fields=kind == "docx")
            )
            payload["converter"], payload["kind"] = converter, kind
            (workspace / "review.json").write_text(json.dumps(payload, ensure_ascii=False))
        else:
            if kind in {"xlsx", "xlsm"}:
                result, mapping, binding = confirm_xlsx(
                    source,
                    request["decisions"],
                    request["selected_types"],
                    allow_no_matches=request.get("allow_no_matches") is True,
                )
            else:
                result, mapping, binding = confirm(
                    source,
                    request["decisions"],
                    request["selected_types"],
                    allow_no_matches=request.get("allow_no_matches") is True,
                    converter=converter,
                    allow_page_fields=kind == "docx",
                )
            (workspace / "masked.docx").write_bytes(result)
            (workspace / "mapping.yaml").write_text(mapping)
            (workspace / "binding.json").write_text(json.dumps(binding))
        response = {"ok": True}
    except Exception as error:  # noqa: BLE001 - all untrusted parser errors are fixed codes
        code = (
            str(error)
            if type(error).__name__ in {"OfficeContentError", "BatchArchiveError"}
            else getattr(error, "code", "unsupported_rtf")
            if type(error).__name__ == "RtfInputError"
            else "invalid_document"
        )
        response = {"ok": False, "code": code if code in SAFE_CODES else "invalid_document"}
        if code == "formula_target":
            response["locations"] = getattr(error, "locations", [])[:20]
    (workspace / "response.json").write_text(json.dumps(response))
    if request.get("kind") == "rtf" and request.get("action") == "review":
        os._exit(0)


if __name__ == "__main__":
    main()
