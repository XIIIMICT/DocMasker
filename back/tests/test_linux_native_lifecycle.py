"""Linux-only fault checks using a synthetic idle native process family."""

import contextlib
import fcntl
import os
import select
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

import psutil

# The child publishes both live PIDs from inside the new session. A single
# short FIFO write wakes the test as soon as detachment has completed, even
# when the real dictionary monitor is enforcing its three-second deadline.
_PARSER = """#!/bin/sh
set -eu
setsid /bin/sh -c '
    printf "%s %s\\n" "$1" "$$" > "$2"
    exec sleep 60
' fixture "$$" "${0%/*}/ready" &
wait "$!"
"""
_MONITOR = """
import sys
from src.native_supervisor import monitor_child
monitor_child((int(sys.argv[1]),), [sys.argv[2]])
"""
_GUARDIAN = """
import sys
from src.native_supervisor import guard_monitor
fd = int(sys.argv[1])
guard_monitor((fd,), [sys.executable, '-c', sys.argv[2], str(fd), sys.argv[3]])
"""
_CALLER = """
import sys, subprocess, fcntl
from pathlib import Path
with Path('permit').open('a+b') as permit:
    fcntl.flock(permit, fcntl.LOCK_EX)
    guardian = subprocess.Popen([sys.executable, '-c', sys.argv[1], str(permit.fileno()), *sys.argv[2:]],
                                stdin=subprocess.PIPE, pass_fds=(permit.fileno(),))
    guardian.wait(timeout=30)
"""

_DICTIONARY_CALLER = """
import fcntl, os, sys
from pathlib import Path
from src.pdf_to_docx.spelling import _guarded_dictionary
with Path('permit').open('a+b') as permit:
    fcntl.flock(permit, fcntl.LOCK_EX)
    os.chdir(os.environ['PYTHONPATH'])
    _guarded_dictionary(b'^synthetic\\n', (permit.fileno(),))
"""


@unittest.skipUnless(sys.platform == "linux", "Linux subreapers required")
class TestLinuxNativeLifecycle(unittest.TestCase):
    def test_caller_sigkill(self) -> None:
        self._termination("caller")

    def test_monitor_sigkill(self) -> None:
        self._termination("monitor")

    def test_guardian_sigkill(self) -> None:
        self._termination("guardian")

    def test_dictionary_caller_sigkill(self) -> None:
        self._termination("caller", dictionary=True)

    def test_dictionary_monitor_sigkill(self) -> None:
        self._termination("monitor", dictionary=True)

    def test_dictionary_guardian_sigkill(self) -> None:
        self._termination("guardian", dictionary=True)

    def _ready_pids(self, fd: int, caller: subprocess.Popen) -> list[int]:
        deadline = time.monotonic() + 10
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                self.fail("Fixture setup timed out before the detached child announced readiness; no signal sent")
            if select.select([fd], [], [], min(remaining, 0.1))[0]:
                return list(map(int, os.read(fd, 128).split()))
            if caller.poll() is not None:
                self.fail(f"Fixture caller exited with status {caller.returncode} before readiness; no signal sent")

    def _termination(self, target: str, *, dictionary: bool = False) -> None:
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            ready = folder / "ready"
            os.mkfifo(ready, 0o600)
            fake = folder / "parser-fixture"
            fake.write_text(_PARSER)
            fake.chmod(0o700)
            env = {"PYTHONPATH": str(Path(__file__).resolve().parents[1]), "PATH": os.defpath}
            argv = [sys.executable, "-c", _CALLER, _GUARDIAN, _MONITOR, str(fake)]
            if dictionary:
                env["HUNSPELL_CMD"] = str(fake)
                argv = [sys.executable, "-c", _DICTIONARY_CALLER]
            with (
                ready.open("r+b", buffering=0) as channel,
                subprocess.Popen(  # noqa: S603 - controlled synthetic subprocess family
                    argv, cwd=folder, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
                ) as caller,
            ):
                pids = []
                try:
                    pids = self._ready_pids(channel.fileno(), caller)
                    parser, detached = pids
                    assert os.getsid(detached) == detached, "fixture child did not enter a separate session"
                    assert psutil.Process(detached).ppid() == parser, "fixture parser exited before fault injection"
                    monitor = psutil.Process(parser).ppid()
                    guardian = psutil.Process(monitor).ppid()
                    assert psutil.Process(guardian).ppid() == caller.pid
                    pid = {"caller": caller.pid, "monitor": monitor, "guardian": guardian}[target]
                    with (folder / "permit").open("rb+") as probe:
                        assert os.pread(probe.fileno(), 2, 0) == b"1"
                        with self.assertRaises(BlockingIOError):  # noqa: PT027 - also runs in image without pytest
                            fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        os.kill(pid, signal.SIGKILL)
                        deadline = time.monotonic() + 5
                        while True:
                            try:
                                fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
                                break
                            except BlockingIOError:
                                if time.monotonic() >= deadline:
                                    raise
                                time.sleep(0.01)
                        assert os.pread(probe.fileno(), 2, 0) == b""
                        assert not any(psutil.pid_exists(pid) for pid in pids)
                except BaseException:
                    caller.kill()
                    for pid in pids:
                        with contextlib.suppress(ProcessLookupError):
                            os.kill(pid, signal.SIGKILL)
                    raise
