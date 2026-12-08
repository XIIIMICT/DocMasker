import { afterEach, expect, test } from "bun:test";

import { applyAutoTextPatches, checkAutomaticPage } from "./ocr-auto-page";
import type { OcrBlock } from "./ocr-cell-review";

const originalFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = originalFetch;
});
const report = (text: string) => ({
    issues:
        text === "догов0р"
            ? [{ start: 0, end: 7, word: text, suggestions: ["договор"], obvious: true }]
            : [],
    checked_words: 1,
    skipped_words: 0,
    limited: false,
});

test("page automation checks unselected repeated cells in bounded independent batches", async () => {
    const batches: string[][] = [];
    globalThis.fetch = (async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body.obvious_only).toBe(true);
        batches.push(body.texts);
        return Response.json({ reports: body.texts.map(report) });
    }) as typeof fetch;
    const blocks: OcrBlock[] = [
        { kind: "table", rows: Array.from({ length: 65 }, () => ["догов0р"]) },
    ];
    const result = await checkAutomaticPage(blocks, new Set(), new AbortController().signal);
    expect(batches.map((batch) => batch.length)).toEqual([64, 1]);
    expect(result.patches).toHaveLength(65);
    expect(new Set(result.patches.map((patch) => patch.key)).size).toBe(65);
    const corrected = applyAutoTextPatches(blocks, result.patches);
    expect(corrected[0]).toMatchObject({ rows: Array.from({ length: 65 }, () => ["договор"]) });
    expect(blocks[0]).toMatchObject({ rows: Array.from({ length: 65 }, () => ["догов0р"]) });
    const manuallyEdited = applyAutoTextPatches(corrected, [
        { key: "0:0:0", before: "договор", after: "Ручная правка" },
    ]);
    const undone = applyAutoTextPatches(manuallyEdited, result.patches, true);
    expect(undone[0]).toMatchObject({
        rows: [["Ручная правка"], ...Array.from({ length: 64 }, () => ["догов0р"])],
    });
});

test("incomplete and oversized cells are not corrected or reported as checked", async () => {
    globalThis.fetch = (async () =>
        Response.json({
            reports: [{ ...report("догов0р"), limited: true }],
        })) as unknown as typeof fetch;
    const result = await checkAutomaticPage(
        [
            { kind: "paragraph", text: "x".repeat(8001) },
            { kind: "paragraph", text: "догов0р" },
        ],
        new Set(),
        new AbortController().signal,
    );
    expect(result).toEqual({ patches: [], checked: [], skipped: 2 });
});

test("late aborted responses and malformed batches cannot produce page patches", async () => {
    const controller = new AbortController();
    globalThis.fetch = (async () => {
        controller.abort();
        return Response.json({ reports: [report("догов0р")] });
    }) as unknown as typeof fetch;
    const blocks: OcrBlock[] = [{ kind: "paragraph", text: "догов0р" }];
    await expect(checkAutomaticPage(blocks, new Set(), controller.signal)).rejects.toThrow();
    globalThis.fetch = (async () => Response.json({ reports: [] })) as unknown as typeof fetch;
    await expect(
        checkAutomaticPage(blocks, new Set(), new AbortController().signal),
    ).rejects.toThrow("automatic_text_unavailable");
});
