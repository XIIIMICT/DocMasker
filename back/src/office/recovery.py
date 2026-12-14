"""Bounded, authenticated exact-original capsules; no document parsing here."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import stat
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

FORMAT = "kashtanka-original-recovery"
MAX_ORIGINAL = 25 * 1024 * 1024
MAX_KEYS = 40 * 1024 * 1024
MAX_MAPPING = 1024 * 1024
KINDS = frozenset({"docx", "xlsx", "rtf", "xlsm", "pdf"})
_HEX = re.compile(r"[a-f0-9]{64}")
_ID = re.compile(r"[a-zA-Z0-9_-]{1,64}")


class RecoveryError(ValueError):
    """Safe error without input, file names, secret values or parser details."""

    def __init__(self) -> None:
        super().__init__("Ключ повреждён или не соответствует документу. Нужен его собственный ключ восстановления.")


class RecoveryConfigurationError(ValueError):
    def __init__(self) -> None:
        super().__init__("Ключ сервера и его резервная копия недоступны. Восстановление оригинала выключено.")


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


def _private_read(path: Path) -> bytes:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(fd, "rb") as stream:
            meta = os.fstat(stream.fileno())
            if not stat.S_ISREG(meta.st_mode) or meta.st_mode & 0o077 or meta.st_size > 16_384:
                raise RecoveryConfigurationError
            return stream.read(16_385)
    except OSError, ValueError:
        raise RecoveryConfigurationError from None


@dataclass(frozen=True)
class ServerKeys:
    active: str
    keys: dict[str, bytes]

    @classmethod
    def load(cls, primary: Path, backup: Path) -> ServerKeys:
        """Never generate replacement keys on startup; old capsules need the keyring."""
        try:
            if primary.resolve() == backup.resolve() or primary.samefile(backup):
                raise RecoveryConfigurationError
            raw = _private_read(primary)
            if not hmac.compare_digest(raw, _private_read(backup)):
                raise RecoveryConfigurationError
            obj = _read_json(raw)
            if set(obj) != {"version", "active", "keys"} or type(obj["version"]) is not int or obj["version"] != 1:
                raise RecoveryConfigurationError
            entries = obj["keys"]
            if not isinstance(entries, dict) or not 1 <= len(entries) <= 32:
                raise RecoveryConfigurationError
            keys = {key: _decode(value, maximum=32, exact=32) for key, value in entries.items() if _ID.fullmatch(key)}
            if len(keys) != len(entries) or obj["active"] not in keys:
                raise RecoveryConfigurationError
            return cls(obj["active"], keys)
        except RecoveryError, KeyError, TypeError, OSError:
            raise RecoveryConfigurationError from None


def initialize_keys(primary: Path, backup: Path) -> None:
    """Explicit administration only. Both destinations must be new private files."""
    if primary.resolve() == backup.resolve() or primary.exists() or backup.exists():
        raise RecoveryConfigurationError
    identifier = os.urandom(16).hex()
    raw = _json({"version": 1, "active": identifier, "keys": {identifier: _b64(os.urandom(32))}})
    written: list[Path] = []
    try:
        for path in (primary, backup):
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            written.append(path)
            with os.fdopen(fd, "wb") as stream:
                stream.write(raw)
                stream.flush()
                os.fsync(stream.fileno())
        ServerKeys.load(primary, backup)
    except OSError, RecoveryConfigurationError:
        for path in written:
            path.unlink(missing_ok=True)
        raise RecoveryConfigurationError from None


def _derived(master: bytes, salt: bytes) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=salt, info=FORMAT.encode()).derive(master)


def seal_original(
    original: bytes,
    result: bytes,
    mapping_yaml: str,
    kind: str,
    keyring: ServerKeys,
    *,
    engine: str,
    converter: str,
) -> bytes:
    """Copy the exact upload, not a reconstruction; bind the map and result as AAD."""
    if not original or len(original) > MAX_ORIGINAL or kind not in KINDS or len(mapping_yaml.encode()) > MAX_MAPPING:
        raise RecoveryError
    if not result or any(not _ID.fullmatch(value) for value in (engine, converter, keyring.active)):
        raise RecoveryError
    if keyring.active not in keyring.keys or len(keyring.keys[keyring.active]) != 32:
        raise RecoveryConfigurationError
    header = {
        "format": FORMAT,
        "version": 1,
        "key_id": keyring.active,
        "cipher": "aes-256-gcm",
        "kdf": "hkdf-sha256",
        "kind": kind,
        "original_sha256": digest(original),
        "result_sha256": digest(result),
        "original_bytes": len(original),
        "mapping_sha256": digest(mapping_yaml.encode()),
        "engine": engine,
        "converter": converter,
    }
    salt, nonce = os.urandom(32), os.urandom(12)
    encrypted = AESGCM(_derived(keyring.keys[keyring.active], salt)).encrypt(nonce, original, _json(header))
    return _json(
        {
            "header": header,
            "mapping_yaml": mapping_yaml,
            "salt": _b64(salt),
            "nonce": _b64(nonce),
            "ciphertext": _b64(encrypted),
        }
    )


def _pair_key(result: bytes, share: bytes) -> bytes:
    # Bind to actual DOCX bytes. Its public SHA-256 in the header is not a key.
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=share, info=b"kashtanka-office-pair-v2").derive(result)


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


def _open_pair(result: bytes, obj: dict, header: dict, on_restore: Callable[[], None] | None) -> tuple[bytes, str]:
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
    if on_restore:
        on_restore()
    try:
        original = AESGCM(_pair_key(result, share)).decrypt(nonce, ciphertext, _json(header))
    except InvalidTag, ValueError:
        raise RecoveryError from None
    if not original.startswith(rb"{\rtf" if header["kind"] == "rtf" else b"PK\x03\x04"):
        raise RecoveryError
    return original, header["kind"]


def restore_original(
    result: bytes, capsule: bytes, keyring: ServerKeys | None = None, *, on_restore: Callable[[], None] | None = None
) -> tuple[bytes, str]:
    """Authenticate everything before returning any plaintext to an artifact writer."""
    if len(capsule) > MAX_KEYS:
        raise RecoveryError
    obj = _read_json(capsule)
    header = obj.get("header")
    if isinstance(header, dict) and type(header.get("version")) is int and header["version"] == 2:
        return _open_pair(result, obj, header, on_restore)
    if keyring is None:
        raise RecoveryError
    if set(obj) != {"header", "mapping_yaml", "salt", "nonce", "ciphertext"}:
        raise RecoveryError
    h = obj["header"]
    required = {
        "format",
        "version",
        "key_id",
        "cipher",
        "kdf",
        "kind",
        "original_sha256",
        "result_sha256",
        "original_bytes",
        "mapping_sha256",
        "engine",
        "converter",
    }
    if not isinstance(h, dict) or set(h) != required:
        raise RecoveryError
    if (
        h["format"] != FORMAT
        or type(h["version"]) is not int
        or h["version"] != 1
        or h["cipher"] != "aes-256-gcm"
        or h["kdf"] != "hkdf-sha256"
    ):
        raise RecoveryError
    if type(h["original_bytes"]) is not int or not 1 <= h["original_bytes"] <= MAX_ORIGINAL:
        raise RecoveryError
    if not isinstance(h["kind"], str) or h["kind"] not in KINDS:
        raise RecoveryError
    if any(
        not isinstance(h[key], str) or not _HEX.fullmatch(h[key])
        for key in ("original_sha256", "result_sha256", "mapping_sha256")
    ):
        raise RecoveryError
    if any(not isinstance(h[key], str) or not _ID.fullmatch(h[key]) for key in ("engine", "converter", "key_id")):
        raise RecoveryError
    mapping = obj["mapping_yaml"]
    if (
        not isinstance(mapping, str)
        or len(mapping.encode()) > MAX_MAPPING
        or digest(mapping.encode()) != h["mapping_sha256"]
    ):
        raise RecoveryError
    if not hmac.compare_digest(digest(result), h["result_sha256"]) or h["key_id"] not in keyring.keys:
        raise RecoveryError
    salt = _decode(obj["salt"], maximum=32, exact=32)
    nonce = _decode(obj["nonce"], maximum=12, exact=12)
    ciphertext = _decode(obj["ciphertext"], maximum=MAX_ORIGINAL + 16)
    if len(ciphertext) != h["original_bytes"] + 16:
        raise RecoveryError
    if on_restore:
        on_restore()
    try:
        original = AESGCM(_derived(keyring.keys[h["key_id"]], salt)).decrypt(nonce, ciphertext, _json(h))
    except InvalidTag, ValueError:
        raise RecoveryError from None
    if not hmac.compare_digest(digest(original), h["original_sha256"]):
        raise RecoveryError
    return original, h["kind"]
