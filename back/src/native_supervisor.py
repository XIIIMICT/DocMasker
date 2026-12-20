"""Two credential-free Linux subreapers for one local native operation."""

import contextlib
import os
import select
import signal
import subprocess
import sys
import time

from src.native_permit import become_subreaper, guarded, reap_descendants


def monitor_child(
    descriptors: tuple[int, ...], argv: list[str], *, input_fd: int = subprocess.DEVNULL, seconds: int | None = None
) -> int:
    become_subreaper()
    with guarded(descriptors):
        return _supervise(argv, input_fd, seconds)


def guard_monitor(
    descriptors: tuple[int, ...], argv: list[str], *, control_fd: int = 0, payload_fds: tuple[int, ...] = ()
) -> int:
    """Adopt the parser family if its immediate subreaper is killed."""
    become_subreaper()
    if any(os.fstat(fd).st_size for fd in descriptors):
        return 1
    monitor = subprocess.Popen(  # noqa: S603 - same credential-free module, fixed monitor entry
        argv, stdin=subprocess.PIPE, pass_fds=(*descriptors, *payload_fds), close_fds=True, start_new_session=True
    )
    try:
        while monitor.poll() is None:
            if select.select([control_fd], [], [], 0.1)[0]:
                break
    finally:
        # EOF also reaches the monitor when the guardian itself receives SIGKILL.
        if monitor.stdin is not None:
            monitor.stdin.close()
        try:
            result = monitor.wait(timeout=5)
        except subprocess.TimeoutExpired:
            monitor.kill()
            result = monitor.wait()
        reap_descendants()
        # At entry we held clean, locked descriptions. A killed monitor may
        # have left a mark; no child of this subreaper remains to use the slot.
        for fd in descriptors:
            os.ftruncate(fd, 0)
    return result


def _supervise(argv: list[str], input_fd: int, seconds: int | None) -> int:
    process = subprocess.Popen(  # noqa: S603 - validated child, all capacity descriptors closed
        argv, stdin=input_fd, close_fds=True, start_new_session=True
    )
    deadline = None if seconds is None else time.monotonic() + seconds
    try:
        while process.poll() is None:
            wait = 0.1 if deadline is None else min(0.1, deadline - time.monotonic())
            if wait <= 0 or select.select([sys.stdin], [], [], wait)[0]:
                break
    finally:
        if process.poll() is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
        result = process.wait()
        reap_descendants()
    return result
