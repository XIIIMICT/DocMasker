"""Observe one explicitly named synthetic project until stopped or timed out."""

import argparse
import contextlib
import json
import shutil
import signal
import subprocess
import time
from pathlib import Path
from types import FrameType


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project")
    parser.add_argument("output", type=Path)
    parser.add_argument("--seconds", type=int, default=7200)
    args = parser.parse_args()
    if not 1 <= args.seconds <= 86400:
        parser.error("duration must be between 1 and 86400 seconds")
    args.output.mkdir(parents=True, exist_ok=True)
    probe = Path(__file__).with_name("read-cgroup.py").read_text()
    services = {"back", "worker", "worker-enhanced", "basic", "enhanced", "enhanced-2", "basic-pdf", "enhanced-pdf"}
    services.update({"office-enhanced", "office-enhanced-2", "pdf-enhanced"})
    docker = shutil.which("docker")
    if not docker:
        parser.error("docker CLI unavailable")
    ids = subprocess.check_output(  # noqa: S603 - fixed argv, no shell
        [docker, "ps", "-q", "--filter", f"label=com.docker.compose.project={args.project}"], text=True
    ).split()
    if not ids:
        parser.error("project has no running containers")
    # Inspect only the fixed numeric/process and service-label fields.
    template = (
        '[{{json (index .Config.Labels "com.docker.compose.service")}},'
        '{{json (index .Config.Labels "com.docker.compose.container-number")}},{{.State.Pid}}]'
    )
    records = subprocess.check_output(  # noqa: S603 - fixed argv, no shell
        [docker, "inspect", "-f", template, *ids], text=True
    ).splitlines()
    processes = []
    stopped = False

    def stop(_signal: int, _frame: FrameType | None) -> None:
        nonlocal stopped
        stopped = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    with contextlib.ExitStack() as resources:
        try:
            for container, metadata in zip(ids, records, strict=True):
                service, ordinal, pid = json.loads(metadata)
                if service not in services:
                    continue
                output = resources.enter_context((args.output / f"{service}-{ordinal}.tsv").open("x"))
                command = [
                    docker,
                    "exec",
                    "-i",
                    container,
                    "/app/.venv/bin/python",
                    "-u",
                    "-c",
                    probe,
                    str(pid),
                    str(args.seconds + 15),
                    service,
                ]
                processes.append(subprocess.Popen(command, stdin=subprocess.PIPE, stdout=output))  # noqa: S603 - fixed argv
            if not processes:
                parser.error("project has no measured services")
            deadline = time.monotonic() + args.seconds
            while not stopped and time.monotonic() < deadline:
                if any(proc.poll() is not None for proc in processes):
                    message = "a project observer stopped before its deadline"
                    raise SystemExit(message)
                time.sleep(0.25)
        finally:
            for proc in processes:
                if proc.stdin:
                    with contextlib.suppress(BrokenPipeError):
                        proc.stdin.write(b"stop\n")
                        proc.stdin.close()
            for proc in processes:
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.terminate()
                    proc.wait(timeout=5)


if __name__ == "__main__":
    main()
