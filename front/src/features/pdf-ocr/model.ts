export type Box = [number, number, number, number];
export interface PdfCandidate {
    label: string;
    label_title: string;
    dictionary_match?: boolean;
    checksum_valid?: boolean | null;
    id: string;
    page: number;
    raster_sha256: string;
    text: string;
    value: string | null;
    currency: string | null;
    role: string;
    reason: string;
    warnings: string[];
    box: Box;
    regions: Box[];
    decision: "pending" | "accepted" | "rejected";
    review_kind?: "manual";
    origin?: "manual";
}
export interface PdfPage {
    page: number;
    width: number;
    height: number;
    raster_sha256: string;
    ocr_status: "ready" | "error" | "not_requested";
    candidates: PdfCandidate[];
}
export interface PdfReview {
    selected_types: string[];
    analysis_id: string;
    source_sha256: string;
    pages: PdfPage[];
}
export function pointInRaster(
    x: number,
    y: number,
    rect: { left: number; top: number; width: number; height: number },
    page: PdfPage,
): [number, number] {
    return [
        Math.max(0, Math.min(page.width, ((x - rect.left) / rect.width) * page.width)),
        Math.max(0, Math.min(page.height, ((y - rect.top) / rect.height) * page.height)),
    ];
}
export function drawnBox(a: [number, number], b: [number, number]): Box | null {
    const box: Box = [
        Math.floor(Math.min(a[0], b[0])),
        Math.floor(Math.min(a[1], b[1])),
        Math.ceil(Math.max(a[0], b[0])),
        Math.ceil(Math.max(a[1], b[1])),
    ];
    return box[2] - box[0] >= 3 && box[3] - box[1] >= 3 ? box : null;
}
export function editCandidate(item: PdfCandidate, box: Box): PdfCandidate {
    return { ...item, box, regions: [box], review_kind: "manual", decision: "pending" };
}

/** Changing the interpretation invalidates metadata produced by the detector. */
export function retypeCandidate(item: PdfCandidate, label: string, title: string): PdfCandidate {
    return {
        ...item,
        label,
        label_title: title,
        value: null,
        currency: null,
        role: "entity",
        dictionary_match: undefined,
        checksum_valid: undefined,
        reason: "Тип области изменён вручную. Проверьте область по скану.",
        warnings: [],
        decision: "pending",
        review_kind: "manual",
    };
}
