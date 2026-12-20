"""Explicit local preflight diagnostic; no document text or paths are emitted."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from src.masking.rtf_input import RtfInputError, RtfInputLimits, validate_rtf_input


def diagnose(source: bytes) -> dict:
    try:
        validate_rtf_input(source)
    except RtfInputError as error:
        return {"ok": False, "code": error.code, "refusal": error.diagnostic}
    return {"ok": True}


def main() -> int:
    if len(sys.argv) != 2:
        sys.stdout.write('{"ok":false,"code":"diagnostic_usage"}\n')
        return 2
    try:
        with Path(sys.argv[1]).open("rb") as stream:
            source = stream.read(RtfInputLimits().max_bytes + 1)
    except OSError:
        sys.stdout.write('{"ok":false,"code":"unreadable_rtf"}\n')
        return 2
    sys.stdout.write(json.dumps(diagnose(source)) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
