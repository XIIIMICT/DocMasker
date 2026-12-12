"""
Fail-closed Linux parser launcher: Landlock, seccomp and resource ceilings.

This executable intentionally imports no application config, database or auth.
It is invoked with a sanitized environment and closed inherited descriptors.
"""

from __future__ import annotations

import ctypes
import errno
import json
import os
import platform
import resource
import stat
import sys
from pathlib import Path


class IsolationUnavailableError(RuntimeError):
    """The required OS boundary cannot be established; never run unconfined."""


class _Ruleset(ctypes.Structure):
    _fields_ = [("fs", ctypes.c_uint64), ("net", ctypes.c_uint64), ("scoped", ctypes.c_uint64)]


class _PathRule(ctypes.Structure):
    _pack_ = 1
    _fields_ = [("allowed", ctypes.c_uint64), ("parent", ctypes.c_int32)]


def confine(
    workspace: Path,
    read_paths: list[Path],
    *,
    memory: int,
    cpu: int,
    file_bytes: int,
    read_directories: list[Path] | None = None,
) -> None:
    if sys.platform != "linux" or platform.machine() not in {"x86_64", "aarch64"}:
        raise IsolationUnavailableError
    libc = ctypes.CDLL(None, use_errno=True)
    abi = libc.syscall(444, 0, 0, 1)
    if abi < 6:
        raise IsolationUnavailableError
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
    resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))
    resource.setrlimit(resource.RLIMIT_FSIZE, (file_bytes, file_bytes))
    resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
    # no_new_privs is inherited across exec; neither setuid binaries nor file
    # capabilities can escape the domain established here.
    if libc.prctl(38, 1, 0, 0, 0):
        raise IsolationUnavailableError
    handled = (1 << 16) - 1
    ruleset = _Ruleset(handled, 3, 3)
    fd = libc.syscall(444, ctypes.byref(ruleset), ctypes.sizeof(ruleset), 0)
    if fd < 0:
        raise IsolationUnavailableError
    try:
        read = (1 << 0) | (1 << 2) | (1 << 3)
        write = handled & ~((1 << 0) | (1 << 6) | (1 << 11))
        grants = [(path, read) for path in read_paths]
        grants.extend((path, 1 << 3) for path in (read_directories or []))
        grants.append((workspace, write))
        grants.extend((Path(name), (1 << 2) | (1 << 1)) for name in ("/dev/null", "/dev/urandom", "/dev/random"))
        for path, rights in grants:
            if not path.exists():
                continue
            directory = os.open(path, os.O_PATH | os.O_CLOEXEC)
            try:
                is_directory = stat.S_ISDIR(os.fstat(directory).st_mode)
                file_rights = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 14) | (1 << 15)
                effective = rights if is_directory else rights & file_rights
                rule = _PathRule(effective, directory)
                if libc.syscall(445, fd, 1, ctypes.byref(rule), 0):
                    raise IsolationUnavailableError
            finally:
                os.close(directory)
        if libc.syscall(446, fd, 0):
            raise IsolationUnavailableError
    finally:
        os.close(fd)
    # libseccomp resolves native syscall numbers and architecture checks.
    seccomp = ctypes.CDLL("libseccomp.so.2", use_errno=True)
    seccomp.seccomp_init.argtypes = [ctypes.c_uint32]
    seccomp.seccomp_init.restype = ctypes.c_void_p
    seccomp.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    seccomp.seccomp_rule_add_array.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.c_int,
        ctypes.c_uint,
        ctypes.c_void_p,
    ]
    seccomp.seccomp_load.argtypes = [ctypes.c_void_p]
    seccomp.seccomp_release.argtypes = [ctypes.c_void_p]
    context = seccomp.seccomp_init(0x7FFF0000)
    if not context:
        raise IsolationUnavailableError
    try:
        denied = 0x50000 | errno.EPERM
        for name in (
            "socket",
            "connect",
            "sendto",
            "sendmsg",
            "sendmmsg",
            "ptrace",
            "process_vm_readv",
            "process_vm_writev",
            "bpf",
            "perf_event_open",
            "mount",
            "umount2",
            "unshare",
            "setns",
            "userfaultfd",
            "io_uring_setup",
            "io_uring_enter",
            "io_uring_register",
            "open_by_handle_at",
            "keyctl",
            "add_key",
            "request_key",
        ):
            number = seccomp.seccomp_syscall_resolve_name(name.encode())
            if number >= 0 and seccomp.seccomp_rule_add_array(context, denied, number, 0, None):
                raise IsolationUnavailableError
        if seccomp.seccomp_load(context):
            raise IsolationUnavailableError
    finally:
        seccomp.seccomp_release(context)


def main() -> None:
    try:
        policy_path = Path(sys.argv[1])
        policy = json.loads(policy_path.read_bytes())
        workspace = Path(policy["workspace"]).resolve(strict=True)
        os.chdir(workspace)
        os.umask(0o077)
        confine(
            workspace,
            [Path(p) for p in policy["read_paths"]],
            memory=policy["memory"],
            cpu=policy["cpu"],
            file_bytes=policy["file_bytes"],
            read_directories=[Path(p) for p in policy.get("read_directories", [])],
        )
        os.execve(policy["argv"][0], policy["argv"], dict(os.environ))  # noqa: S606 - trusted controller argv, no shell
    except OSError, ValueError, KeyError, IsolationUnavailableError:
        # Never emit interpreter tracebacks, paths, input or inherited settings.
        sys.stderr.write("office_isolation_unavailable\n")
        raise SystemExit(78) from None


if __name__ == "__main__":
    main()
