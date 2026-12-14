"""Bounded recovery of indexed Office pairs with a single published result."""

import io
import re
import stat
import zipfile
import zlib
from collections.abc import Callable
from functools import partial
from typing import Literal

from src.office.recovery import MAX_KEYS, MAX_ORIGINAL, ServerKeys, restore_original

MAX_PACKAGE_BYTES = 100 * 1024**2
MAX_PAIRS = 20
MEMBER = re.compile(r"document-([0-9]{3})\.(docx|xlsx|yaml)")


class BatchRecoveryError(ValueError):
    """An invalid package or one invalid pair, named by its safe archive index."""

    def __init__(
        self,
        number: str | None = None,
        reason: Literal["invalid_member", "missing_pair", "mismatched_pair", "too_large"] = "invalid_member",
    ) -> None:
        super().__init__(number)
        self.number = number
        self.reason = reason


def _member_bytes(source: zipfile.ZipFile, info: zipfile.ZipInfo) -> bytes:
    with source.open(info) as stream:
        result = b"".join(iter(lambda: stream.read(65536), b""))
    if len(result) != info.file_size:
        raise zipfile.BadZipFile
    return result


def restore_batch(data: bytes, keyring: ServerKeys | None, report: Callable[[str, int], None] | None = None) -> bytes:
    if not data or len(data) > MAX_PACKAGE_BYTES:
        raise BatchRecoveryError
    output = io.BytesIO()
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as source:
            entries = source.infolist()
            if not 1 <= len(entries) <= MAX_PAIRS * 2:
                raise BatchRecoveryError
            pairs: dict[str, dict[str, zipfile.ZipInfo]] = {}
            expanded = 0
            for item in entries:
                match = MEMBER.fullmatch(item.orig_filename)
                if not match:
                    raise BatchRecoveryError
                number, extension = match.groups()
                member_type = "key" if extension == "yaml" else "file"
                pair = pairs.setdefault(number, {})
                size_limit = MAX_KEYS if member_type == "key" else MAX_ORIGINAL
                expanded += item.file_size
                if (
                    number == "000"
                    or member_type in pair
                    or len(pairs) > MAX_PAIRS
                    or item.flag_bits & 1
                    or not 0 < item.file_size <= size_limit
                    or stat.S_IFMT(item.external_attr >> 16) not in {0, stat.S_IFREG}
                    or item.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}
                    or expanded > MAX_PACKAGE_BYTES
                ):
                    raise BatchRecoveryError(number)
                pair[member_type] = item
            restored_size = 0
            with zipfile.ZipFile(output, "w", zipfile.ZIP_STORED) as result:
                for number, pair in sorted(pairs.items()):
                    if report:
                        report(number, 0)
                    if set(pair) != {"file", "key"}:
                        raise BatchRecoveryError(number, "missing_pair")
                    try:
                        masked = _member_bytes(source, pair["file"])
                        keys = _member_bytes(source, pair["key"])
                    except (zipfile.BadZipFile, zlib.error, EOFError, OSError) as error:
                        raise BatchRecoveryError(number) from error
                    try:
                        if report:
                            report(number, 1)
                        original, extension = restore_original(
                            masked, keys, keyring, on_restore=partial(report, number, 2) if report else None
                        )
                    except ValueError as error:
                        raise BatchRecoveryError(number, "mismatched_pair") from error
                    if extension not in {"docx", "rtf", "xlsx", "xlsm"}:
                        raise BatchRecoveryError(number)
                    expected = "xlsx" if extension in {"xlsx", "xlsm"} else "docx"
                    if not pair["file"].orig_filename.endswith(f".{expected}"):
                        raise BatchRecoveryError(number, "mismatched_pair")
                    restored_size += len(original)
                    if restored_size > MAX_PACKAGE_BYTES:
                        raise BatchRecoveryError(number, "too_large")
                    if report:
                        report(number, 3)
                    result.writestr(f"original-{number}.{extension}", original)
                    if report:
                        report(number, 4)
    except (zipfile.BadZipFile, UnicodeError, zlib.error, EOFError, OSError) as error:
        raise BatchRecoveryError from error
    return output.getvalue()
