import { expect, test } from "bun:test";

import type { ReviewResponse } from "@/features/masking/xlsx-review-data";

import { mergePdfMoneyHints, type PdfMoneyHints } from "./import-review";

const source = {
    money_review: { source_sha256: "source", candidates: [], observations: [], coverage: [] },
} as unknown as ReviewResponse;
const hints = {
    version: 1,
    source_sha256: "source",
    money_review: {
        source_sha256: "source",
        manual: [{ sheet: "Страница 1", row: 2, column: 2, value: "1250", start: 0, end: 4 }],
        decisions: [{ id: "money:manual:one", decision: "pending" }],
    },
    candidates: [
        {
            id: "money:manual:one",
            kind: "amount",
            sheet: "Страница 1",
            row: 2,
            column: 2,
            source_value: "1250",
            start: 0,
            end: 4,
            decision: "pending",
        },
    ],
} as PdfMoneyHints;

test("PDF hints are opt-in, source-bound and remain pending", () => {
    expect(mergePdfMoneyHints(source, hints, false)).toEqual({ review: source, manual: {} });
    const result = mergePdfMoneyHints(source, hints, true);
    expect(result.review.money_review!.candidates[0].decision).toBe("pending");
    expect(result.manual["money:manual:one"]).toEqual(hints.money_review.manual[0]);
    expect(
        mergePdfMoneyHints(result.review, hints, true).review.money_review!.candidates,
    ).toHaveLength(1);
    expect(source.money_review!.candidates).toHaveLength(0);
});

test("PDF hints cannot migrate to another workbook or conceal accepted decisions", () => {
    expect(() => mergePdfMoneyHints(source, { ...hints, source_sha256: "other" }, true)).toThrow(
        "другой книге",
    );
    const forged = structuredClone(hints);
    (forged.money_review.decisions[0] as { decision: string }).decision = "accepted";
    expect(() => mergePdfMoneyHints(source, forged, true)).toThrow("привязка");
    const shifted = structuredClone(hints);
    shifted.money_review.manual[0].column = 3;
    expect(() => mergePdfMoneyHints(source, shifted, true)).toThrow("привязка");
});
