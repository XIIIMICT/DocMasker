"""Start at most one explicitly requested strict handler from the trusted host."""

import hashlib
import os
import subprocess
import sys
import tempfile
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path


@contextmanager
def _lock(name: str) -> Generator[Path]:
    root = Path(__file__).resolve().parents[3]
    token = hashlib.sha256(str(root).encode()).hexdigest()[:16]
    path = Path(tempfile.gettempdir()) / f"docmasker-once-{token}-{name}.lock"
    with path.open("a+b") as stream:
        if os.name == "nt":
            import msvcrt  # noqa: PLC0415

            stream.seek(0)
            if not stream.read(1):
                stream.write(b"0")
                stream.flush()
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl  # noqa: PLC0415

            fcntl.flock(stream, fcntl.LOCK_EX)
        try:
            yield root
        finally:
            if os.name == "nt":
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream, fcntl.LOCK_UN)


def main() -> None:
    if (
        len(sys.argv) not in {2, 3}
        or sys.argv[1] not in {"office", "pdf"}
        or (len(sys.argv) == 3 and sys.argv[2] != "--service")
    ):
        msg = "Expected office or pdf, optionally followed by --service."
        raise SystemExit(msg)
    name = sys.argv[1]
    service = f"{name}-once"
    supervised = len(sys.argv) == 3
    with _lock(name) as root:
        compose = ["docker", "compose", "--profile", "strict"]
        running = subprocess.run(  # noqa: S603 - fixed executable and allowlisted service
            [*compose, "ps", "--status", "running", "-q", service], cwd=root, capture_output=True, check=True, text=True
        )
        if running.stdout.strip():
            msg = "The single-use handler is already running."
            raise SystemExit(msg)
        subprocess.run([*compose, "build", service], cwd=root, check=True)  # noqa: S603
        while True:
            create = ["create", "--no-build", service]
            if supervised:
                create.insert(2, "--force-recreate")
            for args in (create, ["start", service]):
                subprocess.run([*compose, *args], cwd=root, check=True)  # noqa: S603
            if not supervised:
                return
            container = subprocess.run(  # noqa: S603 - fixed executable and allowlisted service
                [*compose, "ps", "--all", "-q", service], cwd=root, capture_output=True, check=True, text=True
            ).stdout.strip()
            if not 12 <= len(container) <= 64 or any(char not in "0123456789abcdef" for char in container):
                msg = "The single-use handler could not be identified."
                raise SystemExit(msg)
            completed = subprocess.run(  # noqa: S603 - fixed executable and validated container id
                ["docker", "wait", container],  # noqa: S607 - same fixed Docker executable as Compose above
                cwd=root,
                capture_output=True,
                check=True,
                text=True,
            )
            if completed.stdout.strip() != "0":
                msg = "The single-use handler failed; automatic restart stopped."
                raise SystemExit(msg)


if __name__ == "__main__":
    try:
        main()
    except OSError, subprocess.SubprocessError:
        message = "The single-use handler could not be started."
        raise SystemExit(message) from None
