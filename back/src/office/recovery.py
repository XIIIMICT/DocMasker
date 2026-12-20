"""Portable Office pairs. An exact masked document and its independent share recover the original."""

import base64
import hashlib
import json
import os
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

FORMAT = "docmasker-original-recovery"
MAX_ORIGINAL = 25 * 1024 * 1024
MAX_KEYS = 40 * 1024 * 1024


class RecoveryError(ValueError):
    """The pair failed structure, binding or authentication checks."""


def _json(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def _pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise RecoveryError
        result[key] = value
    return result


def _read_json(data: bytes) -> dict:
    try:
        value = json.loads(data, object_pairs_hook=_pairs)
        if not isinstance(value, dict):
            raise RecoveryError
    except ValueError, UnicodeError, RecursionError:
        raise RecoveryError from None
    return value


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _decode(value: object, *, maximum: int, exact: int | None = None) -> bytes:
    if not isinstance(value, str) or len(value) > 4 * ((maximum + 2) // 3):
        raise RecoveryError
    try:
        data = base64.b64decode(value, validate=True)
    except ValueError, TypeError:
        raise RecoveryError from None
    if len(data) > maximum or (exact is not None and len(data) != exact) or _b64(data) != value:
        raise RecoveryError
    return data


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _pair_key(result: bytes, share: bytes) -> bytes:
    # Bind to actual DOCX bytes. Its public SHA-256 in the header is not a key.
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=share, info=b"docmasker-office-pair-v2").derive(result)


def seal_pair(original: bytes, result: bytes, kind: str) -> bytes:
    """Portable pair. No plaintext substitutions or original digest in this envelope."""
    if (
        kind not in {"rtf", "docx", "xlsx", "xlsm"}
        or not original
        or len(original) > MAX_ORIGINAL
        or not result
        or len(result) > MAX_ORIGINAL
    ):
        raise RecoveryError
    header = {
        "format": FORMAT,
        "version": 2,
        "kind": kind,
        "cipher": "aes-256-gcm",
        "kdf": "hkdf-sha256-office",
        "result_sha256": digest(result),
    }
    share, nonce = os.urandom(32), os.urandom(12)
    ciphertext = AESGCM(_pair_key(result, share)).encrypt(nonce, original, _json(header))
    return _json({"header": header, "share": _b64(share), "nonce": _b64(nonce), "ciphertext": _b64(ciphertext)})


def _open_pair(result: bytes, obj: dict, header: dict) -> tuple[bytes, str]:
    if (
        set(obj) != {"header", "share", "nonce", "ciphertext"}
        or not result
        or len(result) > MAX_ORIGINAL
        or not isinstance(header.get("kind"), str)
        or header["kind"] not in {"rtf", "docx", "xlsx", "xlsm"}
        or header
        != {
            "format": FORMAT,
            "version": 2,
            "kind": header["kind"],
            "cipher": "aes-256-gcm",
            "kdf": "hkdf-sha256-office",
            "result_sha256": digest(result),
        }
    ):
        raise RecoveryError
    share = _decode(obj["share"], maximum=32, exact=32)
    nonce = _decode(obj["nonce"], maximum=12, exact=12)
    ciphertext = _decode(obj["ciphertext"], maximum=MAX_ORIGINAL + 16)
    try:
        original = AESGCM(_pair_key(result, share)).decrypt(nonce, ciphertext, _json(header))
    except InvalidTag, ValueError:
        raise RecoveryError from None
    if not original.startswith(rb"{\rtf" if header["kind"] == "rtf" else b"PK\x03\x04"):
        raise RecoveryError
    return original, header["kind"]


def restore_original(result: bytes, capsule: bytes) -> tuple[bytes, str]:
    if len(capsule) > MAX_KEYS:
        raise RecoveryError
    obj = _read_json(capsule)
    header = obj.get("header")
    if not isinstance(header, dict) or type(header.get("version")) is not int or header["version"] != 2:
        raise RecoveryError
    return _open_pair(result, obj, header)
