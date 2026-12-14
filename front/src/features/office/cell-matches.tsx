import { Fragment } from "react";

import type { ReviewCandidate } from "@/shared/api/docx-review";

import type { OfficeDecision } from "./api";

export function CellMatches({
    value,
    matches,
    selectedId,
    decisions,
    onSelect,
}: {
    value: string;
    matches: ReviewCandidate[];
    selectedId: string;
    decisions: Map<string, OfficeDecision>;
    onSelect: (item: ReviewCandidate) => void;
}) {
    const points = Array.from(value);
    const accepted = matches.filter((item) => decisions.get(item.id)?.accepted);
    let cursor = 0;
    const fragments = matches.map((item) => {
        if (item.start < cursor || points.slice(item.start, item.end).join("") !== item.text)
            return null;
        const decision = decisions.get(item.id);
        if (
            decision?.accepted === false &&
            accepted.some((other) => item.start < other.end && other.start < item.end)
        )
            return null;
        const before = points.slice(cursor, item.start).join("");
        cursor = item.end;
        const colour = decision?.accepted
            ? "bg-success/20"
            : decision
              ? "bg-default"
              : "bg-warning/20";
        const selected = item.id === selectedId;
        return (
            <Fragment key={item.id}>
                {before}
                <mark className={`${colour} text-foreground`}>
                    <button
                        type="button"
                        aria-pressed={selected}
                        className={selected ? "underline decoration-2 underline-offset-2" : ""}
                        onClick={() => onSelect(item)}
                    >
                        {item.text}
                    </button>
                </mark>
            </Fragment>
        );
    });
    return (
        <>
            {fragments}
            {points.slice(cursor).join("")}
        </>
    );
}
