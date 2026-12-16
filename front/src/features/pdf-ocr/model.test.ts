import { describe, expect, test } from "bun:test";

import {
    drawnBox,
    applyPdfDecision,
    changePdfCandidate,
    editCandidate,
    nextPdfConflict,
    pointInRaster,
    regionText,
    retypeCandidate,
    type PdfCandidate,
    type PdfPage,
} from "./model";

describe("PDF canonical page coordinates", () => {
    const page = { width: 1200, height: 1800 } as PdfPage;
    test("CSS zoom and offsets never change raster coordinates", () => {
        expect(
            pointInRaster(350, 500, { left: 50, top: 50, width: 600, height: 900 }, page),
        ).toEqual([600, 900]);
        expect(
            pointInRaster(650, 950, { left: 50, top: 50, width: 1200, height: 1800 }, page),
        ).toEqual([600, 900]);
        expect(pointInRaster(-1, -1, { left: 50, top: 50, width: 600, height: 900 }, page)).toEqual(
            [0, 0],
        );
    });
    test("reversed drawing is normalized, empty accidental clicks are rejected", () => {
        expect(drawnBox([40, 50], [10, 20])).toEqual([10, 20, 40, 50]);
        expect(drawnBox([40, 50], [41, 51])).toBeNull();
    });
    test("editing accepted geometry requires an explicit new decision", () => {
        const candidate = {
            id: "p1-c1",
            decision: "accepted",
            regions: [[10, 20, 40, 50]],
        } as PdfCandidate;
        expect(editCandidate(candidate, [20, 30, 50, 60])).toMatchObject({
            id: "p1-c1",
            decision: "pending",
            review_kind: "manual",
            regions: [[20, 30, 50, 60]],
        });
        expect(candidate.decision).toBe("accepted");
    });
    test("changing a type clears detector metadata and requires explicit acceptance", () => {
        const candidate = {
            id: "p1-c1",
            label: "amount",
            value: "1250",
            currency: "RUB",
            role: "unit_price",
            dictionary_match: true,
            checksum_valid: true,
            decision: "accepted",
            regions: [[10, 20, 40, 50]],
        } as PdfCandidate;
        expect(retypeCandidate(candidate, "person", "Физлица")).toMatchObject({
            id: "p1-c1",
            label: "person",
            label_title: "Физлица",
            value: null,
            currency: null,
            role: "entity",
            dictionary_match: undefined,
            checksum_valid: undefined,
            decision: "pending",
            review_kind: "manual",
            regions: candidate.regions,
        });
        expect(candidate.decision).toBe("accepted");
    });
});

describe("PDF explicit covering mask", () => {
    const region = (id: string, box: [number, number, number, number], decision = "pending") =>
        ({ id, page: 1, regions: [box], box, decision, label: "address" }) as PdfCandidate;
    test("a drawn full address explicitly includes its contained findings, never a separate address", () => {
        const partial = region("partial", [20, 20, 60, 35]);
        const rejected = region("rejected", [70, 20, 100, 35], "rejected");
        const control = region("control", [160, 20, 200, 35]);
        const full = {
            ...region("manual-full", [10, 10, 120, 50]),
            review_kind: "manual" as const,
        };
        const items = [partial, rejected, control, full];
        expect(() => applyPdfDecision(items, full.id, "accepted")).toThrow();
        const accepted = applyPdfDecision(items, full.id, "accepted", true);
        expect(accepted[0]).toMatchObject({ decision: "accepted", merged_into: full.id });
        expect(accepted[1]).toMatchObject({ decision: "accepted", merged_into: full.id });
        expect(accepted[2]).toEqual(control);
        expect(accepted[3]).toMatchObject({ decision: "accepted" });
        expect(items[0].decision).toBe("pending");
        const edited = changePdfCandidate(accepted, editCandidate(full, [10, 10, 50, 50]));
        expect(edited[0].decision).toBe("pending");
        expect(edited[0].merged_into).toBeUndefined();
        expect(edited[1].decision).toBe("pending");
        expect(edited[3].decision).toBe("pending");
    });
    test("partial intersections and automatic proposals cannot absorb neighboring masks", () => {
        const a = region("first", [10, 10, 60, 30]);
        const b = { ...region("manual-second", [40, 10, 90, 30]), review_kind: "manual" as const };
        expect(() => applyPdfDecision([a, b], b.id, "accepted", true)).toThrow();
        expect(() =>
            applyPdfDecision([a, region("auto", [0, 0, 100, 50])], "auto", "accepted", true),
        ).toThrow();
    });
    test("next conflict visits distinct pairs on their own pages and wraps", () => {
        const first = region("first", [10, 10, 60, 30]);
        const second = region("second", [40, 10, 90, 30]);
        const third = { ...region("third", [10, 10, 60, 30], "accepted"), page: 2 };
        const fourth = { ...region("fourth", [50, 20, 95, 30], "rejected"), page: 2 };
        const merged = { ...region("merged", [10, 10, 90, 30], "accepted"), merged_into: first.id };
        const items = [first, second, merged, third, fourth];
        expect(nextPdfConflict(items, null)).toEqual([first, second]);
        expect(nextPdfConflict(items, ["first", "second"])).toEqual([third, fourth]);
        expect(nextPdfConflict(items, ["third", "fourth"])).toEqual([first, second]);
        expect(nextPdfConflict(items, ["removed", "second"])).toEqual([first, second]);
        expect(nextPdfConflict([first, merged, third], null)).toBeNull();
        expect(nextPdfConflict([{ ...third, decision: "rejected" }, fourth], null)).toBeNull();
    });
    test("full address text comes from all OCR words in the area, ordered by scan lines", () => {
        const page = {
            words: [
                { id: "2", line: 1, text: "д. 17", box: [10, 40, 50, 55] },
                { id: "outside", line: 0, text: "Контроль", box: [200, 10, 250, 30] },
                { id: "1b", line: 0, text: "Тестовая,", box: [50, 10, 100, 30] },
                { id: "1a", line: 0, text: "ул.", box: [10, 10, 40, 30] },
            ],
        } as PdfPage;
        expect(regionText(page, [5, 5, 110, 60])).toBe("ул. Тестовая, д. 17");
        expect(regionText({} as PdfPage, [5, 5, 110, 60])).toBe("");
    });
});
