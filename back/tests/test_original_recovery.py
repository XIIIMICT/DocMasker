"""Synthetic exact-original capsules and private, backed-up server keys."""

import hashlib
import json
import runpy
from pathlib import Path

import pytest

from src.office import recovery
from src.office.recovery import (
    MAX_MAPPING,
    MAX_ORIGINAL,
    RecoveryConfigurationError,
    RecoveryError,
    ServerKeys,
    initialize_keys,
    restore_original,
    seal_original,
)


@pytest.fixture
def keys(tmp_path: Path) -> ServerKeys:
    primary, backup = tmp_path / "primary.json", tmp_path / "backup.json"
    initialize_keys(primary, backup)
    return ServerKeys.load(primary, backup)


def sealed(keys: ServerKeys) -> bytes:
    return seal_original(
        b"synthetic original\x00\xff",
        b"masked document",
        "Физлица:\n  PERSON_1: Учебное значение\n",
        "docx",
        keys,
        engine="test_1",
        converter="none",
    )


@pytest.mark.parametrize("kind", ["docx", "xlsx", "xlsm", "rtf", "pdf"])
def test_exact_original_is_independent_of_source_and_session_files(tmp_path, keys, kind):
    original = b"\x00\xff\x01" + bytes(range(256)) * 100
    upload = tmp_path / "upload"
    upload.write_bytes(original)
    capsule = seal_original(upload.read_bytes(), b"masked document", "", kind, keys, engine="test_1", converter="none")
    upload.unlink()
    restored, restored_kind = restore_original(b"masked document", capsule, keys)
    assert restored_kind == kind
    assert hashlib.sha256(restored).digest() == hashlib.sha256(original).digest()
    assert original not in capsule


def test_capsules_are_randomized_even_for_equal_uploads(keys):
    assert sealed(keys) != sealed(keys)


@pytest.mark.parametrize(
    "override",
    [{"version": True}, {"unknown": True}, {"keys": {}}, {"keys": []}, {"active": "missing"}, {"active": []}],
)
def test_malformed_master_and_backup_fail_closed(tmp_path, override):
    primary, backup = tmp_path / "primary.json", tmp_path / "backup.json"
    initialize_keys(primary, backup)
    value = json.loads(primary.read_bytes()) | override
    for path in (primary, backup):
        path.write_text(json.dumps(value))
        path.chmod(0o600)
    with pytest.raises(RecoveryConfigurationError):
        ServerKeys.load(primary, backup)


def test_initialization_failure_removes_only_new_primary(tmp_path):
    primary, backup = tmp_path / "primary.json", tmp_path / "missing" / "backup.json"
    with pytest.raises(RecoveryConfigurationError):
        initialize_keys(primary, backup)
    assert not primary.exists()


@pytest.mark.parametrize("keyring", [ServerKeys("missing", {}), ServerKeys("short", {"short": b"short"})])
def test_invalid_master_never_seals_plaintext(keyring):
    with pytest.raises(RecoveryConfigurationError):
        seal_original(b"synthetic", b"masked", "", "docx", keyring, engine="test_1", converter="none")


def test_oversized_capsule_is_refused_before_json_parse(keys, monkeypatch):
    capsule = sealed(keys)
    monkeypatch.setattr(recovery, "MAX_KEYS", 8)
    with pytest.raises(RecoveryError):
        restore_original(b"masked document", capsule, keys)


def test_explicit_key_cli_creates_private_backup_without_printing_values(tmp_path, monkeypatch, capsys):
    primary, backup = tmp_path / "primary.json", tmp_path / "backup.json"
    monkeypatch.setattr("sys.argv", ["key_admin", "--primary", str(primary), "--backup", str(backup)])
    runpy.run_module("src.office.key_admin", run_name="__main__")
    assert primary.read_bytes() == backup.read_bytes()
    assert ServerKeys.load(primary, backup).active
    captured = capsys.readouterr()
    assert "созданы" in captured.out
    assert primary.read_text() not in captured.out


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("format", "foreign"),
        ("version", True),
        ("version", 2),
        ("key_id", "foreign"),
        ("key_id", []),
        ("cipher", "aes-128-gcm"),
        ("kdf", "none"),
        ("kind", "exe"),
        ("kind", {}),
        ("original_bytes", True),
        ("original_bytes", -1),
        ("original_bytes", MAX_ORIGINAL + 1),
        ("original_bytes", 1),
        ("original_sha256", "0" * 64),
        ("original_sha256", []),
        ("result_sha256", "0" * 64),
        ("mapping_sha256", "0" * 64),
        ("engine", "other-engine"),
        ("converter", "other-converter"),
    ],
)
def test_header_tampering_never_returns_plaintext(keys, field, value):
    obj = json.loads(sealed(keys))
    obj["header"][field] = value
    with pytest.raises(RecoveryError):
        restore_original(b"masked document", json.dumps(obj).encode(), keys)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("salt", "!"),
        ("salt", ""),
        ("nonce", ""),
        ("nonce", None),
        ("ciphertext", "!"),
        ("ciphertext", ""),
        ("mapping_yaml", "changed"),
        ("mapping_yaml", None),
        ("mapping_yaml", "x" * (MAX_MAPPING + 1)),
    ],
)
def test_payload_tampering_is_refused(keys, field, value):
    obj = json.loads(sealed(keys))
    obj[field] = value
    with pytest.raises(RecoveryError):
        restore_original(b"masked document", json.dumps(obj).encode(), keys)


def test_equal_names_do_not_replace_content_binding(keys):
    with pytest.raises(RecoveryError):
        restore_original(b"different document", sealed(keys), keys)


def test_same_key_identifier_with_foreign_secret_is_refused(keys):
    foreign = ServerKeys(keys.active, {keys.active: bytes(32)})
    with pytest.raises(RecoveryError):
        restore_original(b"masked document", sealed(keys), foreign)


@pytest.mark.parametrize("data", [b"", b"[]", b"{", b"\xff", b'{"header":{},"header":{}}', b"{}"])
def test_malformed_capsules_are_refused(keys, data):
    with pytest.raises(RecoveryError):
        restore_original(b"masked document", data, keys)


def test_unknown_or_missing_capsule_fields_are_refused(keys):
    obj = json.loads(sealed(keys))
    obj["unknown"] = "no"
    with pytest.raises(RecoveryError):
        restore_original(b"masked document", json.dumps(obj).encode(), keys)
    obj.pop("unknown")
    obj["header"].pop("engine")
    with pytest.raises(RecoveryError):
        restore_original(b"masked document", json.dumps(obj).encode(), keys)


@pytest.mark.parametrize(
    ("original", "result", "mapping", "kind"),
    [
        (b"", b"result", "", "docx"),
        (b"o", b"", "", "docx"),
        (b"o", b"r", "", "exe"),
        (b"o", b"r", "x" * (MAX_MAPPING + 1), "docx"),
    ],
)
def test_invalid_sealing_request_is_refused(keys, original, result, mapping, kind):
    with pytest.raises(RecoveryError):
        seal_original(original, result, mapping, kind, keys, engine="test_1", converter="none")


def test_server_keys_require_separate_private_matching_backup(tmp_path):
    primary, backup = tmp_path / "primary", tmp_path / "backup"
    initialize_keys(primary, backup)
    assert primary.read_bytes() == backup.read_bytes()
    assert primary.stat().st_mode & 0o777 == 0o600
    with pytest.raises(RecoveryConfigurationError):
        initialize_keys(primary, backup)
    with pytest.raises(RecoveryConfigurationError):
        ServerKeys.load(primary, primary)
    backup.chmod(0o644)
    with pytest.raises(RecoveryConfigurationError):
        ServerKeys.load(primary, backup)
    backup.chmod(0o600)
    backup.write_bytes(b"{}")
    with pytest.raises(RecoveryConfigurationError):
        ServerKeys.load(primary, backup)
    backup.unlink()
    with pytest.raises(RecoveryConfigurationError):
        ServerKeys.load(primary, backup)


def test_symlink_backup_is_not_accepted(tmp_path):
    primary, backup = tmp_path / "primary", tmp_path / "backup"
    initialize_keys(primary, backup)
    backup.unlink()
    backup.symlink_to(primary)
    with pytest.raises(RecoveryConfigurationError):
        ServerKeys.load(primary, backup)


@pytest.mark.parametrize(
    ("kind", "source"), [("rtf", rb"{\rtf1 SyntheticCanary}"), ("docx", b"PK\x03\x04SyntheticCanary")]
)
def test_pair_needs_only_downloads(kind, source, keys):
    document = b"PK\x03\x04masked"
    capsule = recovery.seal_pair(source, document, kind)
    assert b"SyntheticCanary" not in capsule
    assert capsule != recovery.seal_pair(source, document, kind)
    assert restore_original(document, capsule) == (source, kind)
    assert restore_original(document, capsule, keys) == (source, kind)
    with pytest.raises(RecoveryError):
        restore_original(document + b"x", capsule)
    for field in ("share", "nonce", "ciphertext"):
        data = json.loads(capsule)
        data[field] = ("A" if data[field][0] != "A" else "B") + data[field][1:]
        with pytest.raises(RecoveryError):
            restore_original(document, json.dumps(data).encode())
    for change in ({"version": 2.0}, {"kind": "pdf"}, {"kind": []}, {"cipher": "plain"}, {"format": "other"}):
        data = json.loads(capsule)
        data["header"].update(change)
        with pytest.raises(RecoveryError):
            restore_original(document, json.dumps(data).encode())


def test_old_pair_cannot_downgrade_to_keyless_recovery(keys):
    with pytest.raises(RecoveryError):
        restore_original(b"masked document", sealed(keys))
