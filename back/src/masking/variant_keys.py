"""Bind each selective-review download to its own separate restoration keys."""

from __future__ import annotations

import base64
import hashlib
import json
import struct
from typing import TYPE_CHECKING

from .mapping import MaskKeys

if TYPE_CHECKING:
    from collections.abc import Sequence

_PREFIX = "# review-variant-v1 "
_MARKER = b"KASHTANKA_REVIEW_VARIANT_V1:"


class VariantKeysError(ValueError):
    """The selected document and keys are from different variants or are damaged."""

    def __init__(self) -> None:
        super().__init__(
            "Ключи не соответствуют этому варианту документа. Выберите скачанный документ и его собственный YAML."
        )


def _comment(source: bytes, replacement: bytes | None = None) -> bytes:
    # Replace only the EOCD comment, retaining the exact package bytes used by
    # the existing XLSX money recovery hash. No original value enters the marker.
    offset = source.rfind(b"PK\x05\x06", max(0, len(source) - 65557))
    if offset < 0 or offset + 22 > len(source):
        raise VariantKeysError
    size = struct.unpack_from("<H", source, offset + 20)[0]
    if offset + 22 + size != len(source):
        raise VariantKeysError
    if replacement is None:
        return source[offset + 22 :]
    if len(replacement) > 65535:
        raise VariantKeysError
    return source[: offset + 20] + struct.pack("<H", len(replacement)) + replacement


def _base_keys(keys: MaskKeys) -> str:
    original = keys.to_yaml() or "Профиль: russian-default\n"
    return original if original.endswith("\n") else original + "\n"


class _VariantKeys(MaskKeys):
    def __init__(self, original: MaskKeys, metadata: dict[str, object]) -> None:
        self.__dict__.update(original.__dict__)
        self._original = original
        self._metadata = metadata

    def to_yaml(self) -> str:
        original = _base_keys(self._original)
        encoded = base64.b64encode(json.dumps(self._metadata, separators=(",", ":")).encode()).decode()
        return original + _PREFIX + encoded + "\n"


def bind_variant(source: bytes, keys: MaskKeys, analysis_id: str, labels: Sequence[str]) -> tuple[bytes, MaskKeys]:
    identifier = hashlib.sha256((analysis_id + hashlib.sha256(source).hexdigest()).encode()).hexdigest()
    comment = _comment(source)
    result = _comment(source, _MARKER + identifier.encode())
    metadata = {
        "id": identifier,
        "output_sha256": hashlib.sha256(result).hexdigest(),
        "keys_sha256": hashlib.sha256(_base_keys(keys).encode()).hexdigest(),
        "previous_comment": base64.b64encode(comment).decode(),
        "analysis_id": analysis_id,
        "selected_types": list(labels),
    }
    return result, _VariantKeys(keys, metadata)


def unbind_variant(source: bytes, keys_yaml: str) -> tuple[bytes, str]:
    # Browser multipart forms normalize text fields to CRLF. YAML line endings
    # are transport syntax, not original entity values (which remain escaped).
    lines = keys_yaml.replace("\r\n", "\n").splitlines(keepends=True)
    if not any(line.startswith(_PREFIX) for line in lines) and _MARKER not in source[-65557:]:
        return source, keys_yaml
    marker = _comment(source)
    metadata_lines = [line for line in lines if line.startswith(_PREFIX)]
    if not metadata_lines and not marker.startswith(_MARKER):
        return source, keys_yaml
    try:
        if len(metadata_lines) != 1 or len(metadata_lines[0]) > 200000:
            raise VariantKeysError
        metadata = json.loads(base64.b64decode(metadata_lines[0][len(_PREFIX) :].strip(), validate=True))
        original_keys = "".join(line for line in lines if not line.startswith(_PREFIX))
        if (
            marker != _MARKER + metadata["id"].encode()
            or metadata["output_sha256"] != hashlib.sha256(source).hexdigest()
            or metadata["keys_sha256"] != hashlib.sha256(original_keys.encode()).hexdigest()
        ):
            raise VariantKeysError
        previous = base64.b64decode(metadata["previous_comment"], validate=True)
        return _comment(source, previous), original_keys
    except (ValueError, KeyError, TypeError, AttributeError) as error:
        raise VariantKeysError from error
