import { expect, test } from "bun:test";

import { columnLetter, nextReviewCell, reviewCells, type OcrBlock } from "./ocr-cell-review";

const blocks: OcrBlock[] = [
    { kind: "paragraph", text: "Синтетическая смета" },
    {
        kind: "table",
        rows: [
            ["Цена, руб.", ""],
            ["1250", "1250"],
            ["", "0"],
        ],
        merges: [[0, 0, 0, 1]],
    },
    { kind: "paragraph", text: "Конец" },
];

test("review addresses match Excel spacing and skip covered merge cells", () => {
    expect(reviewCells(blocks).map((cell) => [cell.address, cell.value])).toEqual([
        ["A1", "Синтетическая смета"],
        ["A2", "Цена, руб."],
        ["A3", "1250"],
        ["B3", "1250"],
        ["A4", ""],
        ["B4", "0"],
        ["A6", "Конец"],
    ]);
    expect([0, 25, 26, 51, 52].map(columnLetter)).toEqual(["A", "Z", "AA", "AZ", "BA"]);
});

test("acceptance advances by occurrence, keeps equal values independent and wraps to earlier pending cells", () => {
    const cells = reviewCells(blocks);
    const checked = new Set([cells[1].key, cells[2].key]);
    expect(nextReviewCell(cells, cells[2].key, checked)?.address).toBe("B3");
    expect(checked.has(cells[3].key)).toBe(false);
    const later = new Set(cells.slice(1).map((cell) => cell.key));
    expect(nextReviewCell(cells, cells.at(-1)!.key, later)?.address).toBe("A1");
    expect(nextReviewCell(cells, "absent", new Set())?.address).toBe("A1");
    expect(nextReviewCell(cells, cells[2].key, new Set(cells.map((cell) => cell.key)))).toBeNull();
    expect(nextReviewCell([], "absent", new Set())).toBeNull();
});
