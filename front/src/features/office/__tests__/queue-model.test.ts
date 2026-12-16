import { expect, test } from "bun:test";

import { counters, measuredProgress, stableOrder } from "../queue-model";

test("active includes queued; expiry ignores missing dates and expired entries", () => {
    expect(
        counters(
            [
                { state: "queued", expires: 600_000 },
                { state: "running", expires: NaN },
                { state: "review", expires: -1 },
                { state: "error", expires: 900_001 },
            ],
            0,
        ),
    ).toEqual({ active: 2, review: 1, error: 1, soon: 1 });
});
test("refresh preserves surviving ID order even for identical filenames", () => {
    expect(stableOrder(["pdf:2", "office:1"], ["office:1", "pdf:3", "pdf:2"])).toEqual([
        "pdf:2",
        "office:1",
        "pdf:3",
    ]);
});
test("unknown or invalid progress never becomes a percentage", () => {
    for (const value of [undefined, NaN, -1, 101]) expect(measuredProgress(value)).toBeUndefined();
    expect(measuredProgress(0)).toBe(0);
    expect(measuredProgress(62)).toBe(62);
});
