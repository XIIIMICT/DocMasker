export type OcrBlock =
    | { kind: "paragraph"; text: string }
    | { kind: "table"; rows: string[][]; merges?: number[][]; source_box?: number[] };

export type OcrCell = {
    block: number;
    row: number | null;
    column: number;
    address: string;
    key: string;
    value: string;
};

export function columnLetter(column: number): string {
    let result = "";
    for (let index = column + 1; index > 0; index = Math.floor((index - 1) / 26))
        result = String.fromCharCode(65 + ((index - 1) % 26)) + result;
    return result;
}

/** Use workbook coordinates and only visible anchors of merged cells. */
export function reviewCells(blocks: OcrBlock[]): OcrCell[] {
    const cells: OcrCell[] = [];
    let offset = 0;
    for (const [block, item] of blocks.entries()) {
        const values = item.kind === "table" ? item.rows : [[item.text]];
        for (const [row, valuesRow] of values.entries())
            for (const [column, value] of valuesRow.entries()) {
                const merge =
                    item.kind === "table"
                        ? item.merges?.find(
                              ([a, b, c, d]) => a <= row && row <= c && b <= column && column <= d,
                          )
                        : null;
                if (merge && (merge[0] !== row || merge[1] !== column)) continue;
                const sourceRow = item.kind === "table" ? row : null;
                cells.push({
                    block,
                    row: sourceRow,
                    column,
                    value,
                    address: `${columnLetter(column)}${offset + row + 1}`,
                    key: `${block}:${sourceRow}:${column}`,
                });
            }
        offset += values.length + (item.kind === "table" ? 1 : 0);
    }
    return cells;
}

/** Advance by position, wrapping to earlier pending cells without grouping duplicates. */
export function nextReviewCell(
    cells: OcrCell[],
    current: string,
    reviewed: ReadonlySet<string>,
): OcrCell | null {
    const index = cells.findIndex((cell) => cell.key === current);
    for (let step = 1; step <= cells.length; step++) {
        const cell = cells[(index + step) % cells.length];
        if (!reviewed.has(cell.key)) return cell;
    }
    return null;
}
