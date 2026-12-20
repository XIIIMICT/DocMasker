"""The result-bound Office pair never accepts another document or altered keys."""

import json

import pytest

from src.office.recovery import RecoveryError, restore_original, seal_pair


@pytest.mark.parametrize("kind", ["docx", "xlsx", "xlsm", "rtf"])
def test_pair_recovers_the_exact_original_and_rejects_substitutions(kind: str) -> None:
    original = (rb"{\rtf" if kind == "rtf" else b"PK\x03\x04") + b"\x00synthetic original"
    result = b"PK\x03\x04synthetic masked"
    keys = seal_pair(original, result, kind)
    assert original not in keys
    assert restore_original(result, keys) == (original, kind)
    with pytest.raises(RecoveryError):
        restore_original(result + b"changed", keys)
    payload = json.loads(keys)
    payload["header"]["kind"] = "rtf" if kind != "rtf" else "docx"
    with pytest.raises(RecoveryError):
        restore_original(result, json.dumps(payload).encode())


def test_pair_requires_strict_canonical_envelope() -> None:
    result = b"PK\x03\x04masked"
    capsule = seal_pair(b"PK\x03\x04original", result, "docx")
    payload = json.loads(capsule)
    payload["share"] += "="
    with pytest.raises(RecoveryError):
        restore_original(result, json.dumps(payload).encode())
    with pytest.raises(RecoveryError):
        restore_original(result, b'{"header":{},"header":{}}')
    with pytest.raises(RecoveryError):
        restore_original(result, b'{"header":{"version":1}}')
