"""Source-bound decisions form a single nonoverlapping mask plan for all categories."""

from collections import defaultdict
from typing import Any


def group_accepted_ranges(accepted: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Reject overlaps between amounts, detector proposals and manual selections before rewriting."""
    by_cell: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for item in sorted(accepted, key=lambda selection: (selection["part"], selection["start"])):
        group = by_cell[item["part"]]
        if group and group[-1]["end"] > item["start"]:
            raise ValueError("overlapping_masks")
        group.append(item)
    return by_cell
