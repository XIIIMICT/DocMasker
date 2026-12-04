import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";

import type { TextRange } from "./corrections";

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
    decision: Decision;
    assigned: boolean;
    range?: TextRange;
};

export type XlsxAxis = { sheet: string; axis: "row" | "column"; index: number };
export type XlsxAssignment = XlsxAxis & { label: string };

export type PreviewCell = { coordinate: string; row: number; column: number; value: string };
export type SheetPreview = {
    name: string;
    row_count: number;
    column_count: number;
    cells: PreviewCell[];
};
export type ReviewResponse = { proposals: XlsxProposal[]; sheets: SheetPreview[] };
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

export function axisTitle(target: XlsxAxis): string {
    return target.axis === "column"
        ? `Столбец ${columnName(target.index)}`
        : `Строка ${target.index}`;
}

export function sameAxis(a: XlsxAxis, b: XlsxAxis): boolean {
    return a.sheet === b.sheet && a.axis === b.axis && a.index === b.index;
}
