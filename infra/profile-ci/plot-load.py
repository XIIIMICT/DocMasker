"""Plot only aggregate scenario results from summarize-load.py (matplotlib)."""

import argparse
import json
import math
import statistics
from collections import defaultdict
from pathlib import Path
from typing import Any

import matplotlib as mpl

mpl.use("Agg")
import matplotlib.pyplot as plt


def runners(row: dict[str, Any], metric: str) -> float | None:
    values = [
        s[metric]
        for k, s in row["services"].items()
        if k
        in {"enhanced-1", "enhanced-2-1", "office-enhanced-1", "office-enhanced-2-1"}
    ]
    return sum(values) if values else None


def pooled_p95(group: list[dict[str, Any]]) -> float | None:
    if any("ready" not in row.get("latency_histogram_ms", {}) for row in group):
        return None
    observations = sorted(
        value
        for row in group
        for value, count in row["latency_histogram_ms"]["ready"]
        for _ in range(count)
    )
    return (
        observations[math.ceil(len(observations) * 0.95) - 1] / 1000
        if observations
        else None
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "inputs", nargs="+", help="N1=baseline.ndjson [N2=candidate.ndjson]"
    )
    parser.add_argument("--scenario", choices=("office", "mixed"), default="office")
    args = parser.parse_args()
    fig, axes = plt.subplots(2, 4, figsize=(16, 7.8), layout="constrained")
    titles = [
        "Full ZIP cycle, seconds",
        "Restored ZIP documents/min",
        "Review throughput, documents/min",
        "Review p95, seconds",
        "Sum of Office runner peaks, MiB",
        "Mean Office runner CPU, cores",
        "Docker VM iowait, %",
        "Unsuccessful sessions per burst",
    ]
    for item in args.inputs:
        label, path = item.split("=", 1)
        runs = [json.loads(line) for line in Path(path).read_text().splitlines()]
        zips = [r for r in runs if r["scenario"] == "zip" and r["success"]]
        axes.flat[0].plot(
            range(1, len(zips) + 1),
            [r["wall_ms"] / 1000 for r in zips],
            "o-",
            label=label,
        )
        axes.flat[1].plot(
            range(1, len(zips) + 1),
            [3 * r["completed_per_min"] for r in zips],
            "o-",
            label=label,
        )
        groups = defaultdict(list)
        for run in runs:
            if run["scenario"] == args.scenario:
                groups[run["sessions"]].append(run)
        points = sorted(groups.items())
        if points:
            axes.flat[2].plot(
                [n for n, _ in points],
                [
                    60000
                    * sum(r["success"] for r in group)
                    / sum(r["wall_ms"] for r in group)
                    for _, group in points
                ],
                "o-",
                label=label,
            )
        latency = [
            (n, value)
            for n, group in points
            if (value := pooled_p95(group)) is not None
        ]
        if latency:
            axes.flat[3].plot(*zip(*latency, strict=True), "o-", label=label)
        for i, measure in enumerate(
            [
                lambda r: runners(r, "peak_cgroup_mib"),
                lambda r: runners(r, "mean_cpu_cores"),
                lambda r: r["services"].get("back-1", {}).get("vm_iowait_pct"),
                lambda r: r["sessions"] - r["success"],
            ],
            4,
        ):
            points = []
            for n, group in sorted(groups.items()):
                measured = [v for r in group if (v := measure(r)) is not None]
                if measured:
                    points.append((n, statistics.median(measured)))
            if points:
                x, y = zip(*points, strict=True)
                axes.flat[i].plot(x, y, "o-", label=label)
    for i, ax in enumerate(axes.flat):
        ax.set_title(titles[i], loc="left")
        ax.set_xlabel("Repetition" if i < 2 else "Concurrent sessions")
        if i >= 2:
            ax.set_xticks([1, 5, 10, 30])
        ax.grid(axis="y", alpha=0.25)
        if ax.lines:
            ax.legend(frameon=False)
    fig.suptitle(
        f"Enhanced synthetic workload · {args.scenario} bursts · local Docker VM"
    )
    fig.savefig(args.output, dpi=150)
    plt.close(fig)


if __name__ == "__main__":
    main()
