import { reviewCells, type OcrBlock } from "./ocr-cell-review";
import { obviousSpellingReplacement, validSpellingReport } from "./ocr-spelling-model";

export type AutoTextPatch = { key: string; before: string; after: string };
export const autoTextIdentity = (key: string, value: string) => JSON.stringify([key, value]);

/** Bounded page batches reuse the local server's protected finite rules only. */
export async function checkAutomaticPage(
    blocks: OcrBlock[],
    seen: ReadonlySet<string>,
    signal: AbortSignal,
): Promise<{ patches: AutoTextPatch[]; checked: string[]; skipped: number }> {
    const patches: AutoTextPatch[] = [];
    const checked: string[] = [];
    let skipped = 0;
    const pending = reviewCells(blocks).filter(
        (cell) => cell.value.trim() && !seen.has(autoTextIdentity(cell.key, cell.value)),
    );
    for (let at = 0; at < pending.length;) {
        const batch: typeof pending = [];
        let size = 0;
        while (at < pending.length && batch.length < 64) {
            const cell = pending[at];
            const length = Array.from(cell.value).length;
            if (length > 8000) {
                skipped++;
                at++;
                continue;
            }
            if (size + length > 8000 && batch.length) break;
            batch.push(cell);
            size += length;
            at++;
        }
        if (!batch.length) continue;
        signal.throwIfAborted();
        const response = await fetch("/api/pdf-to-docx/spelling", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ texts: batch.map((cell) => cell.value), obvious_only: true }),
            signal,
            cache: "no-store",
        });
        const data = await response.json();
        signal.throwIfAborted();
        if (!response.ok || !Array.isArray(data?.reports) || data.reports.length !== batch.length)
            throw new Error("automatic_text_unavailable");
        for (const [index, cell] of batch.entries()) {
            const report: unknown = data.reports[index];
            if (!validSpellingReport(report, cell.value)) throw new Error("automatic_text_invalid");
            if (report.limited) {
                skipped++;
                continue;
            }
            checked.push(autoTextIdentity(cell.key, cell.value));
            const next = obviousSpellingReplacement(cell.value, report.issues);
            if (next !== null && next !== cell.value)
                patches.push({ key: cell.key, before: cell.value, after: next });
        }
    }
    return { patches, checked, skipped };
}

/** Exact cell/version binding, including undo: never overwrite a later manual edit. */
export function applyAutoTextPatches(
    blocks: OcrBlock[],
    patches: AutoTextPatch[],
    undo = false,
): OcrBlock[] {
    const values = new Map(reviewCells(blocks).map((cell) => [cell.key, cell]));
    const next = [...blocks];
    for (const patch of patches) {
        const cell = values.get(patch.key);
        if (!cell || cell.value !== (undo ? patch.after : patch.before)) continue;
        const value = undo ? patch.before : patch.after;
        const block = next[cell.block];
        if (block.kind === "paragraph") next[cell.block] = { ...block, text: value };
        else {
            const rows = block.rows.map((row) => [...row]);
            rows[cell.row!][cell.column] = value;
            next[cell.block] = { ...block, rows };
        }
    }
    return next;
}
