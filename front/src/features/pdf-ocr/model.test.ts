import { describe, expect, test } from "bun:test";

import {
    drawnBox,
    editCandidate,
    pointInRaster,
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
