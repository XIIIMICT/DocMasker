"""Join coarse samples to scenario windows without reading document or job data."""

import argparse
import csv
import json
import math
import sys
from pathlib import Path
from typing import Any


def delta(rows: list[dict[str, int]], key: str) -> int:
    return max(0, rows[-1][key] - rows[0][key])


def summarize(start: float, end: float, samples: dict[str, list[dict[str, int]]]) -> dict[str, dict[str, float]]:
    summary = {}
    for service, values in samples.items():
        rows = [row for row in values if start <= row["epoch_s"] <= end]
        if len(rows) < 2:
            continue
        seconds = rows[-1]["epoch_s"] - rows[0]["epoch_s"]
        if seconds <= 0:
            continue
        metrics = {
            "samples": len(rows),
            "seconds_covered": seconds,
            "peak_cgroup_mib": math.ceil(max(r["memory_bytes"] for r in rows) / 1048576),
            "mean_cpu_cores": round(delta(rows, "cpu_us") / seconds / 1e6, 3),
            "throttled_s": round(delta(rows, "throttle_us") / 1e6, 3),
            "io_some_stall_s": round(delta(rows, "io_pressure_us") / 1e6, 3),
            "oom_kills": delta(rows, "oom_kills"),
        }
        if "native_family_rss_bytes" in rows[0]:
            metrics["sampled_peak_descendant_rss_mib"] = math.ceil(
                max(r["native_family_rss_bytes"] for r in rows) / 1048576
            )
            metrics["sampled_peak_anon_mib"] = math.ceil(max(r["anon_bytes"] for r in rows) / 1048576)
        if "peak_bytes" in rows[0]:
            metrics["lifetime_cgroup_peak_mib"] = math.ceil(max(r["peak_bytes"] for r in rows) / 1048576)
            metrics["peak_swap_mib"] = math.ceil(max(r["swap_bytes"] for r in rows) / 1048576)
        if service.startswith(("basic-", "enhanced-", "strict-")):
            metrics["busy_samples_pct"] = round(100 * sum(r["pid1_has_child"] for r in rows) / len(rows), 1)
        if service in {"back-1", "postgres-1"}:
            metrics["vm_iowait_pct"] = round(
                100 * delta(rows, "vm_iowait_ticks") / max(1, delta(rows, "vm_total_ticks")), 2
            )
            if "vm_available_kib" in rows[0]:
                metrics["vm_min_available_mib"] = min(r["vm_available_kib"] for r in rows) // 1024
                metrics["vm_min_swap_free_mib"] = min(r["vm_swap_free_kib"] for r in rows) // 1024
                metrics["vm_swapin_pages"] = delta(rows, "vm_pswpin")
                metrics["vm_swapout_pages"] = delta(rows, "vm_pswpout")
        summary[service] = metrics
    return summary


def overlap(start: float, end: float, samples: dict[str, list[dict[str, int]]]) -> dict[str, Any]:
    office_pairs = (("enhanced-1", "enhanced-2-1"), ("office-enhanced-1", "office-enhanced-2-1"))
    pair = next((names for names in office_pairs if all(name in samples for name in names)), None)
    if pair is None:
        return {"available": False, "reason": "two_office_services_not_sampled"}
    observed = []
    for name in pair:
        observed.append(
            {
                row["epoch_s"]: row
                for row in samples[name]
                if start <= row["epoch_s"] <= end and "child_namespace_pid" in row
            }
        )
    matched = []
    joint = 0
    for tick in sorted(observed[0].keys() & observed[1].keys()):
        rows = [obs[tick] for obs in observed]
        if abs(rows[0]["epoch_ms"] - rows[1]["epoch_ms"]) > 100:
            continue
        joint += 1
        if all(row["child_namespace_pid"] for row in rows):
            matched.append((tick, rows))
    if not joint:
        return {"available": False, "reason": "no_joint_observations"}
    # Consecutive ticks with the same two children establish a sampled overlap span.
    spans: list[list[tuple[int, list[dict[str, int]]]]] = []
    for tick, rows in matched:
        identities = [(r["service_init_vm_pid"], r["child_namespace_pid"]) for r in rows]
        if spans:
            last, prior = spans[-1][-1]
            if tick == last + 1 and identities == [(r["service_init_vm_pid"], r["child_namespace_pid"]) for r in prior]:
                spans[-1].append((tick, rows))
                continue
        spans.append([(tick, rows)])
    best = max(spans, key=len, default=[])
    interval = []
    if best:
        for idx, name in enumerate(pair):
            first, last = best[0][1][idx], best[-1][1][idx]
            interval.append(
                {
                    "service": name,
                    "first_ms": first["epoch_ms"],
                    "last_ms": last["epoch_ms"],
                    "daemon_vm_pid": first["service_init_vm_pid"],
                    "child_namespace_pid": first["child_namespace_pid"],
                }
            )
    return {
        "available": True,
        "service_pair": pair,
        "joint_samples": joint,
        "overlap_samples": len(matched),
        "longest_span_samples": len(best),
        "longest_sampled_span": interval,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sample_dir", type=Path)
    parser.add_argument("runs", nargs="+", type=Path)
    args = parser.parse_args()
    samples = {}
    for file in sorted(args.sample_dir.glob("*.tsv")):
        with file.open() as handle:
            samples[file.stem] = [
                {name: int(val) for name, val in row.items()}
                for row in csv.DictReader(handle, delimiter="\t")
                if all((value or "").isdigit() for value in row.values())
            ]
    for path in args.runs:
        for line in path.read_text().splitlines():
            workload = json.loads(line)
            start = workload["started"] / 1000
            finish = start + workload["wall_ms"] / 1000
            services = summarize(start, finish, samples)
            stage_cpu = {}
            previous = start
            for stage, timestamp in workload.get("stage_end_epoch_ms", {}).items():
                end = timestamp / 1000
                spans = {
                    service: [r for r in rows if previous <= r["epoch_s"] <= end] for service, rows in samples.items()
                }
                stage_cpu[stage] = {
                    service: round(delta(rows, "cpu_us") / 1000) for service, rows in spans.items() if len(rows) >= 2
                }
                previous = end
            report = {
                **workload,
                "services": services,
                "sampled_stage_cpu_ms": stage_cpu,
                "simultaneous_native": overlap(start, finish, samples),
            }
            sys.stdout.write(json.dumps(report) + "\n")


if __name__ == "__main__":
    main()
