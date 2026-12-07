/** Structural overlap only; equal values at independent locations never conflict. */
export function conflictingIds(
    items: {
        id: string;
        start: number;
        end: number;
        decision: string;
        part?: string;
        container_index?: number;
        sheet?: string;
        cell?: string;
    }[],
) {
    const conflicts = new Set<string>();
    const groups = new Map<string, typeof items>();
    for (const item of items) {
        if (item.decision === "rejected") continue;
        const key =
            item.part !== undefined
                ? `${item.part}\0${item.container_index}`
                : `${item.sheet}\0${item.cell}`;
        const group = groups.get(key) ?? [];
        group.push(item);
        groups.set(key, group);
    }
    for (const group of groups.values()) {
        group.sort((a, b) => a.start - b.start);
        for (let i = 0; i < group.length; i++)
            for (let j = i + 1; j < group.length && group[j].start < group[i].end; j++) {
                conflicts.add(group[i].id);
                conflicts.add(group[j].id);
            }
    }
    return conflicts;
}
