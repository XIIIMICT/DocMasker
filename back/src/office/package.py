"""Canonical Office ZIP envelope; document bytes never survive in ZIP metadata."""

import io
import zipfile
from urllib.parse import unquote

from src.office.errors import OfficeContentError


def sanitize_envelope(source: bytes, accepted: list[dict]) -> bytes:
    values = {str(item["text"]) for item in accepted if item.get("text")}
    output = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source)) as archive, zipfile.ZipFile(output, "w") as target:
        for item in archive.infolist():
            if any(value in unquote(item.filename) for value in values):
                code = "accepted_value_remains"
                raise OfficeContentError(code)
            entry = zipfile.ZipInfo(item.filename, date_time=(1980, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.create_system = 3
            entry.external_attr = 0o600 << 16
            target.writestr(entry, archive.read(item))
    return output.getvalue()
