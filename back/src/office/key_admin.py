"""Explicit keyring initialization; never prints keys or paths."""

import argparse
import sys
from pathlib import Path

from .recovery import initialize_keys


def main() -> None:
    parser = argparse.ArgumentParser(description="Создать новый серверный ключ и его резервную копию.")
    parser.add_argument("--primary", required=True, type=Path)
    parser.add_argument("--backup", required=True, type=Path)
    options = parser.parse_args()
    initialize_keys(options.primary, options.backup)
    sys.stdout.write("Ключ и резервная копия созданы. Сохраните резервную копию вне каталога заданий.\n")


if __name__ == "__main__":
    main()
