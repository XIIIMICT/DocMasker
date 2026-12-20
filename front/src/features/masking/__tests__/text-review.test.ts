import { describe, expect, it } from "bun:test";

import type { LabelId } from "@/shared/api/labels.generated";
import { keyEntries, type MaskResponse } from "@/shared/api/mask";

import { remask, type MaskedEntity } from "../corrections";
import {
    confirmReview,
    decide,
    editRange,
    repeatedIds,
    resetReview,
    restoreReviewInput,
    sourceRange,
    startReview,
    textMaskResult,
} from "../text-review";

function automatic(input: string, value: string, label: LabelId = "person"): MaskResponse {
    const entities: MaskedEntity[] = [];
    for (
        let start = input.indexOf(value);
        start >= 0;
        start = input.indexOf(value, start + value.length)
    ) {
        entities.push({ id: String(start), label, start, end: start + value.length, value });
    }
    const { result, keys, stats } = remask(input, entities);
    return {
        text: result,
        keys,
        stats: {
            total: stats.total,
            occurrences_by_label: stats.byLabel,
            unique_by_label: stats.uniqueByLabel,
        },
    };
}

describe("text review", () => {
    it("counts occurrences separately from values and groups only untouched copies", () => {
        const input = "AAA, AAA, AAA";
        const response = automatic(input, "AAA");
        expect(response.text).toBe("[PERSON_1], [PERSON_1], [PERSON_1]");
        expect(response.stats.occurrences_by_label.person).toBe(3);
        expect(response.stats.unique_by_label.person).toBe(1);
        const review = startReview(input, response)!;
        const first = review.candidates[0]!;
        expect(repeatedIds(review, first)).toEqual(["e0", "e1", "e2"]);
        const changed = editRange(review, input, { start: 5, end: 8 }, "person", "e1")!;
        expect(repeatedIds(changed, first)).toEqual(["e0", "e2"]);
        expect(repeatedIds(changed, changed.candidates[1]!)).toEqual(["e1"]);
        expect(confirmReview(input, changed)).toBeNull();
        const resolved = decide(changed, repeatedIds(changed, first), "rejected");
        const snapshot = confirmReview(input, resolved)!;
        expect(snapshot.result).toBe("AAA, [PERSON_1], AAA");
        expect(snapshot.stats.total).toBe(1);
        expect(restoreReviewInput(snapshot.result, snapshot.keys)).toBe(input);
        expect(confirmReview(input, decide(resolved, ["e2"], null))).toBeNull();
        expect(resetReview(resolved)).toEqual(review);
        expect(review.decisions.size).toBe(0);
    });

    it("asks separately about identical amounts", () => {
        const input = "500 и 500";
        const review = startReview(input, automatic(input, "500", "amount"))!;
        expect(repeatedIds(review, review.candidates[0]!)).toEqual(["e0"]);
        expect(confirmReview(input, decide(review, ["e0"], "accepted"))).toBeNull();
    });

    it("renumbers edited ranges in document order and regenerates compound keys", () => {
        const input = "NEW / OLD+ / OLD";
        const original = startReview(input, automatic(input, "OLD", "bank_details"))!;
        const relabelled = editRange(original, input, { start: 6, end: 10 }, "passport_ru", "e0")!;
        const added = editRange(relabelled, input, { start: 0, end: 3 }, "bank_details")!;
        const snapshot = confirmReview(input, decide(added, ["e1"], "accepted"))!;
        expect(snapshot.result).toBe("[BANK_DETAILS_1] / [PASSPORT_RU_1] / [BANK_DETAILS_2]");
        expect(new Map(keyEntries(snapshot.keys)).get("[BANK_DETAILS_2]")).toBe("OLD");
        expect(restoreReviewInput(snapshot.result, snapshot.keys)).toBe(input);
        expect(resetReview(added).candidates).toBe(original.original);
    });

    it("maps textarea offsets to actual CRLF, including newlines inside a selection", () => {
        const input = 'X\r\n😀"A\r\nB"\r\nC';
        const range = sourceRange(input, 2, 9);
        expect(input.slice(range.start, range.end)).toBe('😀"A\r\nB"');
        expect(sourceRange(input, 1, 2)).toEqual({ start: 1, end: 3 });
        const review = startReview(input, automatic(input, "missing"))!;
        const edited = editRange(review, input, range, "address")!;
        const snapshot = confirmReview(input, edited)!;
        expect(snapshot.result).toBe("X\r\n[ADDRESS_1]\r\nC");
        expect(restoreReviewInput(snapshot.result, snapshot.keys)).toBe(input);
        expect(editRange(review, input, { start: 4, end: 6 }, "person")).toBeNull();
        expect(editRange(review, input, { start: 3, end: 4 }, "person")).toBeNull();
    });

    it("refuses ambiguous inputs, stale spans, overlap, empty selections and marker collisions", () => {
        const input = "KEY [BANK_DETAILS_1] ABC";
        const review = startReview(input, automatic(input, "KEY"))!;
        const rejected = decide(review, ["e0"], "rejected");
        for (const [start, end] of [
            [-1, 1],
            [0, 0],
            [1, 3],
            [3, 4],
            [4, 7],
            [8, 24],
            [21, 100],
        ] as const) {
            expect(editRange(rejected, input, { start, end }, "address")).toBeNull();
        }
        const collision = editRange(rejected, input, { start: 21, end: 24 }, "bank_details")!;
        expect(confirmReview(input, collision)).toBeNull();
        const valid = decide(review, ["e0"], "accepted");
        expect(confirmReview("NEW" + input.slice(3), valid)).toBeNull();
        expect(
            confirmReview(input, {
                ...valid,
                candidates: [...valid.candidates, ...valid.candidates],
            }),
        ).toBeNull();
        expect(
            restoreReviewInput("[PERSON_1]", "Физлица:\n  - '[EMAIL_1]'\nEmail:\n  - SECRET"),
        ).toBe("[EMAIL_1]");
    });

    it("allows an explicit zero result and subsequent manual masking", () => {
        const input = "ABC [UNKNOWN_2]";
        const review = startReview(input, automatic(input, "absent"))!;
        expect(confirmReview(input, review)).toMatchObject({
            result: input,
            keys: "",
            stats: { total: 0 },
        });
        const manual = editRange(review, input, { start: 0, end: 3 }, "person")!;
        expect(confirmReview(input, manual)?.result).toBe("[PERSON_1] [UNKNOWN_2]");
    });

    it("keeps a read-only paste but blocks TXT if a response cannot be checked", () => {
        const input = "ABC";
        const response = automatic(input, input);
        for (const invalid of [
            { ...response, keys: "" },
            { ...response, keys: "Not a key" },
            { ...response, keys: response.keys + "  - EXTRA\n" },
            { ...response, text: "prefix " + response.text },
            { ...response, stats: { ...response.stats, total: 2 } },
            { ...response, keys: response.keys.replace("ABC", "DEF") },
        ]) {
            expect(textMaskResult(input, invalid, false).textReview).toBeNull();
            expect(() => textMaskResult(input, invalid, true)).toThrow("TXT");
        }
    });
});
