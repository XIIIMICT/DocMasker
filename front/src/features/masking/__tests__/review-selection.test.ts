import { describe, expect, test } from "bun:test";

import { appendReviewContext } from "@/shared/api/review-types";

import { conflictingIds } from "../review-conflicts";

describe("explicit review type scope", () => {
    test("omitted legacy selection and an explicitly empty selection differ", () => {
        const legacy = new FormData();
        appendReviewContext(legacy);
        expect(legacy.has("selected_types")).toBe(false);
        const empty = new FormData();
        appendReviewContext(empty, { selectedTypes: [] });
        expect(empty.get("selected_types")).toBe("[]");
    });
    test("the server analysis identity accompanies apply/manual requests", () => {
        const form = new FormData();
        appendReviewContext(form, {
            selectedTypes: ["person"],
            analysis: {
                id: "synthetic-id",
                source_sha256: "synthetic-hash",
                selected_types: ["person"],
                format: "docx",
            },
        });
        expect(form.get("selected_types")).toBe('["person"]');
        expect(form.get("analysis_id")).toBe("synthetic-id");
    });
});
describe("review conflict locations", () => {
    test("the same nominal at independent coordinates is not a conflict", () => {
        expect(
            conflictingIds([
                { id: "a", sheet: "One", cell: "A1", start: 0, end: 4, decision: "accepted" },
                { id: "b", sheet: "Two", cell: "A1", start: 0, end: 4, decision: "pending" },
            ]).size,
        ).toBe(0);
    });
    test("nested active ranges conflict; rejection and paragraph boundaries do not", () => {
        const items = [
            {
                id: "outer",
                part: "word/document.xml",
                container_index: 0,
                start: 0,
                end: 10,
                decision: "pending",
            },
            {
                id: "inner",
                part: "word/document.xml",
                container_index: 0,
                start: 3,
                end: 5,
                decision: "pending",
            },
            {
                id: "elsewhere",
                part: "word/document.xml",
                container_index: 1,
                start: 3,
                end: 5,
                decision: "pending",
            },
        ];
        expect([...conflictingIds(items)]).toEqual(["outer", "inner"]);
        expect(
            conflictingIds(
                items.map((item) =>
                    item.id === "inner" ? { ...item, decision: "rejected" } : item,
                ),
            ).size,
        ).toBe(0);
    });
});
