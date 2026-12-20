"""Read only numeric Linux resource counters inside a synthetic workload container."""

import os
import select
import signal
import socket
import sys
import time
from pathlib import Path


def pairs(path: Path) -> dict[str, int]:
    return {fields[0].rstrip(":"): int(fields[1]) for line in path.read_text().splitlines() if (fields := line.split())}


def number(path: Path) -> int:
    return int(path.read_text())


def resident_family_bytes(children: list[int]) -> int:
    """Sample descendant RSS; shared pages may appear in more than one process."""
    remaining = list(children)
    seen = set()
    resident_pages = 0
    while remaining:
        pid = remaining.pop()
        if pid in seen:
            continue
        seen.add(pid)
        proc = Path("/proc") / str(pid)
        try:
            resident_pages += int((proc / "statm").read_text().split()[1])
            remaining.extend(int(pid) for pid in (proc / "task" / str(pid) / "children").read_text().split())
        except FileNotFoundError, ProcessLookupError, PermissionError:
            continue
    return resident_pages * os.sysconf("SC_PAGE_SIZE")


def main() -> None:
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)
    cgroup = Path("/sys/fs/cgroup")
    proc = Path("/proc")
    vm_init_pid = int(sys.argv[1])
    parser_service = sys.argv[3] not in {"back", "worker", "worker-enhanced"}
    header = (
        "epoch_s cpu_us throttle_us memory_bytes oom_kills io_pressure_us vm_iowait_ticks vm_total_ticks "
        "pid1_has_child peak_bytes swap_bytes vm_available_kib vm_swap_free_kib vm_pswpin vm_pswpout "
        "epoch_ms service_init_vm_pid child_namespace_pid anon_bytes native_family_rss_bytes"
    )
    sys.stdout.write(header.replace(" ", "\t") + "\n")
    sys.stdout.flush()
    # An abstract-socket binding prevents duplicate observers in this container.
    lock = socket.socket(socket.AF_UNIX)
    lock.bind(b"\0dm-lab-cgroup-sampler")
    deadline = time.monotonic() + int(sys.argv[2])
    while time.monotonic() < deadline:
        control, _, _ = select.select([sys.stdin], [], [], max(0, 1 - time.time() % 1))
        if control:
            os.read(sys.stdin.fileno(), 64)
            return
        now = time.time_ns()
        cpu = pairs(cgroup / "cpu.stat")
        memory = pairs(proc / "meminfo")
        swap = pairs(proc / "vmstat")
        vm = [int(word) for word in (proc / "stat").read_text().splitlines()[0].split()[1:9]]
        pressure = int((cgroup / "io.pressure").read_text().splitlines()[0].split("total=")[1])
        children = [int(pid) for pid in (proc / "1/task/1/children").read_text().split()]
        row = (
            now // 1_000_000_000,
            cpu["usage_usec"],
            cpu["throttled_usec"],
            number(cgroup / "memory.current"),
            pairs(cgroup / "memory.events")["oom_kill"],
            pressure,
            vm[4],
            sum(vm),
            int(bool(children)),
            number(cgroup / "memory.peak"),
            number(cgroup / "memory.swap.current"),
            memory["MemAvailable"],
            memory["SwapFree"],
            swap["pswpin"],
            swap["pswpout"],
            now // 1_000_000,
            vm_init_pid,
            min(children, default=0),
            pairs(cgroup / "memory.stat")["anon"],
            resident_family_bytes(children) if parser_service else 0,
        )
        sys.stdout.write("\t".join(map(str, row)) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
