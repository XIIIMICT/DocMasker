"""Child process for one conversion. Establish all OS restrictions before parsing input."""

from __future__ import annotations

import os
from pathlib import Path

from src.masking.rtf_input import RtfInputLimits, prepare_document, scan_rtf_for_external_fields, validate_rtf_input
from src.office.isolation import IsolationUnavailableError, confine
from src.office.libreoffice import ConverterError
from src.office.libreoffice import convert as convert_with_kit
from src.office.rtf_wire import MAX_INPUT, MAX_OUTPUT

CONVERTER = Path("/opt/libreoffice26.8/program/soffice.bin")


def _convert(data: bytes, workspace: Path) -> bytes:
    validate_rtf_input(data)
    field_scan = scan_rtf_for_external_fields(data)
    if not field_scan.complete or field_scan.findings:
        raise ValueError
    if not CONVERTER.is_file():
        raise ValueError
    input_path, output_path = workspace / "source.rtf", workspace / "converted"
    document = prepare_document(data, RtfInputLimits())
    if document.pictures:
        from src.office.rtf_raster import LocalOCR, inspect_pictures  # noqa: PLC0415 - load native libraries only for raster jobs

        try:
            inspect_pictures(document.pictures, LocalOCR())
        except (ValueError, OSError, RuntimeError) as error:
            raise ValueError from error
    input_path.write_bytes(document.data)
    output_path.mkdir(mode=0o700)
    profile = workspace / "converter-profile"
    profile.mkdir(mode=0o700)
    # Disable macros and updates before opening any untrusted input. OS isolation
    # independently denies sockets and every path outside this job/runtime.
    (profile / "user").mkdir(mode=0o700)
    (profile / "user/registrymodifications.xcu").write_text(
        '<oor:items xmlns:oor="http://openoffice.org/2001/registry">'
        '<item oor:path="/org.openoffice.Office.Common/Security/Scripting">'
        '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>'
        '<prop oor:name="DisableActiveContent" oor:op="fuse"><value>true</value></prop>'
        '<prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>'
        "</oor:items>"
    )
    candidate = output_path / "source.docx"
    try:
        convert_with_kit(input_path, candidate, profile)
    except (OSError, ValueError, ConverterError) as error:
        raise ValueError from error
    if candidate.is_symlink() or not candidate.is_file() or candidate.stat().st_size > MAX_OUTPUT:
        raise ValueError
    return candidate.read_bytes()


def main() -> None:
    workspace = Path.cwd()
    os.umask(0o077)
    try:
        confine(
            workspace,
            [
                Path(item)
                for item in (
                    "/usr",
                    "/lib",
                    "/lib64",
                    "/etc/ld.so.cache",
                    "/etc/fonts",
                    "/opt/libreoffice26.8",
                    "/proc/self",
                    "/app/.venv",
                    "/app/src",
                )
            ],
            memory=2 * 1024**3,
            cpu=60,
            file_bytes=128 * 1024**2,
            read_directories=[Path("/app")],
        )
    except IsolationUnavailableError, OSError, ValueError:
        os._exit(78)
    try:
        with (workspace / "upload").open("rb") as stream:
            source = stream.read(MAX_INPUT + 1)
        if not source or len(source) > MAX_INPUT:
            os._exit(65)
        output = _convert(source, workspace)
        with (workspace / "result").open("xb") as stream:
            stream.write(output)
    except Exception:  # noqa: BLE001 - suppress native diagnostics at the process boundary
        os._exit(65)
    # LibreOfficeKit owns C++ threads until process exit.
    os._exit(0)
