import data from "./releases.ru.json";

export type ReleaseChanges = {
    added: string[];
    improved: string[];
    fixed: string[];
    important: string[];
};
export type ReleaseEntry = ReleaseChanges & {
    version: string;
    title: string;
    releasedAt: string;
    audience: "operators" | "internal";
    internalReason?: string;
};
export type ReleaseHistoryData = {
    schemaVersion: number;
    releases: ReleaseEntry[];
    draft: (ReleaseChanges & { title: string }) | null;
};

// JSON imports widen string literals; validate the authored record before use.
export const releaseHistory = data as ReleaseHistoryData;
validateReleaseHistory(releaseHistory);

/** Validate authored release notes; never infer public releases from commits. */
export function validateReleaseHistory(history: ReleaseHistoryData): void {
    if (history.schemaVersion !== 1) throw new Error("Unsupported release history schema");
    const versions = new Set<string>();
    let previousDate = "9999-12-31";
    for (const entry of history.releases) {
        if (
            !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(entry.version) ||
            versions.has(entry.version)
        )
            throw new Error("Release versions must be valid and unique");
        versions.add(entry.version);
        if (!entry.title?.trim()) throw new Error("Release title is required");
        if (
            !/^\d{4}-\d{2}-\d{2}$/.test(entry.releasedAt) ||
            !Number.isFinite(Date.parse(entry.releasedAt)) ||
            new Date(entry.releasedAt).toISOString().slice(0, 10) !== entry.releasedAt
        )
            throw new Error("Release date must be a real ISO date");
        if (entry.releasedAt > previousDate)
            throw new Error("Release history must be newest first");
        previousDate = entry.releasedAt;
        if (
            ![entry.added, entry.improved, entry.fixed, entry.important].every(
                (items) =>
                    Array.isArray(items) &&
                    items.every((text) => typeof text === "string" && text.trim().length > 0),
            )
        )
            throw new Error("Release notes must contain nonempty text");
        if (entry.audience === "internal") {
            if (!entry.internalReason?.trim())
                throw new Error("Internal-only release requires an explicit reason");
        } else if (
            entry.audience !== "operators" ||
            ![...entry.added, ...entry.improved, ...entry.fixed].length
        )
            throw new Error("Public release needs operator-visible changes");
    }
}

export function publicReleases(history: ReleaseHistoryData): ReleaseEntry[] {
    return history.releases
        .filter((entry) => entry.audience === "operators")
        .toSorted((a, b) => b.releasedAt.localeCompare(a.releasedAt));
}
