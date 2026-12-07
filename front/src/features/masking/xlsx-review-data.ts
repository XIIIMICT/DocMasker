import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import type { ReviewAnalysis } from "@/shared/api/review-types";

import type { TextRange } from "./corrections";
import type { MoneyReview } from "./xlsx-money-review";

export type Decision = "pending" | "accepted" | "rejected";
export type XlsxProposal = TextRange & {
    id: string;
    sheet: string;
    cell: string;
    row: number;
    column: number;
    value: string;
    text: string;
    label: string;
    detail_kind?: string | null;
    dictionary_match?: boolean;
    decision: Decision;
    assigned: boolean;
    range?: TextRange;
    /** Local review metadata; never included in backend requests. */
    origin?: "automatic" | "manual";
    manuallyCorrected?: boolean;
};

export type XlsxAxis = { sheet: string; axis: "row" | "column"; index: number };
export type XlsxCellRange = {
    sheet: string;
    axis: "range";
    top: number;
    left: number;
    bottom: number;
    right: number;
};
export type XlsxTextTarget = {
    sheet: string;
    axis: "text";
    row: number;
    column: number;
    start: number;
    end: number;
    value: string;
};
export type XlsxTarget = XlsxAxis | XlsxCellRange | XlsxTextTarget;
export type XlsxAssignment = XlsxTarget & { label: string };

export type PreviewCell = { coordinate: string; row: number; column: number; value: string };
export type SheetPreview = {
    name: string;
    row_count: number;
    column_count: number;
    cells: PreviewCell[];
};
export type ReviewResponse = {
    analysis?: ReviewAnalysis;
    proposals: XlsxProposal[];
    sheets: SheetPreview[];
    money_review?: MoneyReview;
};
export type PreviewMode = "original" | "result" | "keys";
export type MaskedPreview = { markers: Record<string, string>; keys: string };

const LABEL_TITLES = new Map(LABEL_CATALOGUE.map((item) => [item.id, item.title]));

export function proposalLabel(item: XlsxProposal): string {
    return item.detail_kind ?? LABEL_TITLES.get(item.label) ?? item.label;
}

export function cellKey(sheet: string, coordinate: string): string {
    return `${sheet}\u0000${coordinate}`;
}

export function columnName(index: number): string {
    let value = index;
    let name = "";
    while (value > 0) {
        value -= 1;
        name = String.fromCharCode(65 + (value % 26)) + name;
        value = Math.floor(value / 26);
    }
    return name;
}

export function axisTitle(target: XlsxTarget): string {
    if (target.axis === "text") return `Фрагмент ${columnName(target.column)}${target.row}`;
    if (target.axis === "range") {
        const first = `${columnName(target.left)}${target.top}`;
        const last = `${columnName(target.right)}${target.bottom}`;
        return first === last ? `Ячейка ${first}` : `Диапазон ${first}:${last}`;
    }
    return target.axis === "column"
        ? `Столбец ${columnName(target.index)}`
        : `Строка ${target.index}`;
}

export function sameAxis(a: XlsxTarget, b: XlsxTarget): boolean {
    if (a.sheet !== b.sheet || a.axis !== b.axis) return false;
    if (a.axis === "range" && b.axis === "range")
        return a.top === b.top && a.left === b.left && a.bottom === b.bottom && a.right === b.right;
    if (a.axis === "text" && b.axis === "text")
        return a.row === b.row && a.column === b.column && a.start === b.start && a.end === b.end;
    return "index" in a && "index" in b && a.index === b.index;
}

export function targetContains(target: XlsxTarget, proposal: XlsxProposal): boolean {
    if (target.sheet !== proposal.sheet) return false;
    if (target.axis === "range")
        return (
            proposal.row >= target.top &&
            proposal.row <= target.bottom &&
            proposal.column >= target.left &&
            proposal.column <= target.right
        );
    if (target.axis === "text")
        return (
            proposal.row === target.row &&
            proposal.column === target.column &&
            proposal.start === target.start &&
            proposal.end === target.end
        );
    return proposal[target.axis] === target.index;
}
