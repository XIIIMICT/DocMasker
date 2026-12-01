"""
Host-side opt-in gate for the one-off Docker seed recipes.

Seeding writes even to a target the migration preflight considers "confirmed",
so ``ALLOW_SEED=1`` is mandatory for every target. The destructive ``--reset``
path needs two more opt-ins plus a verified-backup acknowledgement. This module
is stdlib-only, touches no database, prints no credentials or DSN password and
is run on the host before any Compose command.
"""

from __future__ import annotations

import argparse
import os
import sys
from collections.abc import Mapping, Sequence
from typing import TextIO

MODES = ("seed", "reset")
GATE_EXIT = 2


def render(env: Mapping[str, str], mode: str, stdout: TextIO) -> int:
    """
    Print the gate state and return 0 only when the requested mode is allowed.

    Failures go to stdout on purpose: PowerShell (the Windows `just` shell)
    turns native stderr into a terminating error and would mask the exit 2.
    """
    errors: list[str] = []
    stdout.write("Docker seed guard (credentials are never printed)\n")
    stdout.write(f"  mode                 : {mode}\n")
    seed_ok = env.get("ALLOW_SEED") == "1"
    stdout.write(f"  ALLOW_SEED           : {'set' if seed_ok else 'unset'}\n")
    if not seed_ok:
        errors.append("ALLOW_SEED=1 is required for ANY seed (set it in the operator shell, never in .env)")
    if mode == "reset":
        reset_ok = env.get("ALLOW_SEED_RESET") == "1"
        backup_ok = env.get("SEED_BACKUP_VERIFIED") == "1"
        stdout.write(f"  ALLOW_SEED_RESET     : {'set' if reset_ok else 'unset'}\n")
        stdout.write(f"  SEED_BACKUP_VERIFIED : {'set' if backup_ok else 'unset'}\n")
        if not reset_ok:
            errors.append("ALLOW_SEED_RESET=1 is required for the destructive --reset seed")
        if not backup_ok:
            errors.append(
                "SEED_BACKUP_VERIFIED=1 is required: acknowledge a verified DB dump AND a matching dm-jobs-data copy"
            )
    if errors:
        stdout.writelines(f"ERROR: {error}\n" for error in errors)
        stdout.write("Refusing to run the seed.\n")
        return GATE_EXIT
    stdout.write("Seed guard OK: opt-ins confirmed; the migration preflight still applies.\n")
    return 0


def main(argv: Sequence[str] | None = None, env: Mapping[str, str] | None = None) -> int:
    """CLI entry point; uses the process environment by default."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=MODES, default="seed", help="seed (default) or destructive reset")
    args = parser.parse_args(argv)
    return render(os.environ if env is None else env, args.mode, sys.stdout)


if __name__ == "__main__":
    raise SystemExit(main())
