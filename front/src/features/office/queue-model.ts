export type QueueState = "queued" | "running" | "review" | "export" | "error" | "cancelled";
export function stableOrder(previous: string[], current: string[]) {
    const present = new Set(current);
    const known = new Set(previous);
    return [
        ...previous.filter((key) => present.has(key)),
        ...current.filter((key) => !known.has(key)),
    ];
}
export function measuredProgress(value?: number) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100
        ? value
        : undefined;
}
export function counters(rows: { state: QueueState; expires: number }[], now: number) {
    return {
        active: rows.filter((row) => row.state === "queued" || row.state === "running").length,
        review: rows.filter((row) => row.state === "review").length,
        error: rows.filter((row) => row.state === "error").length,
        soon: rows.filter((row) => row.expires > now && row.expires - now <= 900_000).length,
    };
}
