"""Leased private workspaces; recover abandoned OCR/export files after a crash."""

import fcntl
import shutil
import tempfile
import time
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path

_PREFIXES = (".result-stage-", ".pdf-review-", ".pdf-docx-review-", ".pdf-export-", ".pdf-docx-export-")


@contextmanager
def private_workspace(root: Path, prefix: str) -> Generator[str]:
    with tempfile.TemporaryDirectory(prefix=prefix, dir=root) as folder:
        Path(folder).chmod(0o700)
        with (Path(folder) / ".lease").open("wb") as lease:
            fcntl.flock(lease, fcntl.LOCK_SH)
            yield folder


def cleanup_workspaces(root: Path, ttl_seconds: float) -> int:
    """Only known local workspace names; active leases and symlinks are skipped."""
    cutoff = time.time() - ttl_seconds
    removed = 0
    for folder in root.iterdir():
        if not folder.name.startswith(_PREFIXES) or folder.is_symlink() or not folder.is_dir():
            continue
        try:
            modified = folder.stat().st_mtime
            with (folder / ".lease").open("a+b") as lease:
                try:
                    fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    continue
                if modified <= cutoff:
                    shutil.rmtree(folder)
                    removed += 1
        except FileNotFoundError:
            continue
    return removed
