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
    merged_into?: string;
}
export interface PdfPage {
    page: number;
    width: number;
    height: number;
    raster_sha256: string;
    ocr_status: "ready" | "partial" | "error" | "not_requested";
    ocr_warning_regions?: Box[];
    manual_review_required?: boolean;
    candidates: PdfCandidate[];
    words?: { id: string; text: string; line: number; box: Box }[];
}
export interface PdfReview {
    selected_types: string[];
    analysis_id: string;
    source_sha256: string;
    pages: PdfPage[];
    rotationAvailable?: boolean;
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

function regionsOverlap(a: PdfCandidate, b: PdfCandidate): boolean {
    return a.regions.some((left) =>
        b.regions.some(
            (right) =>
                Math.min(left[2], right[2]) > Math.max(left[0], right[0]) &&
                Math.min(left[3], right[3]) > Math.max(left[1], right[1]),
        ),
    );
}

export function overlappingCandidates(item: PdfCandidate, items: PdfCandidate[]) {
    return items.filter(
        (other) =>
            other.id !== item.id &&
            !other.merged_into &&
            other.page === item.page &&
            regionsOverlap(item, other),
    );
}

export function nextPdfConflict(
    items: PdfCandidate[],
    current: readonly [string, string] | null,
): readonly [PdfCandidate, PdfCandidate] | null {
    const pages = new Map<number, PdfCandidate[]>();
    for (const item of items) {
        if (item.merged_into) continue;
        const page = pages.get(item.page);
        if (page) page.push(item);
        else pages.set(item.page, [item]);
    }
    let first: readonly [PdfCandidate, PdfCandidate] | null = null;
    let passedCurrent = current === null;
    for (const page of pages.values()) {
        for (const [index, a] of page.entries()) {
            for (let other = index + 1; other < page.length; other++) {
                const b = page[other];
                if (a.decision === "rejected" && b.decision === "rejected") continue;
                if (!regionsOverlap(a, b)) continue;
                const pair = [a, b] as const;
                if (passedCurrent) return pair;
                first ??= pair;
                if (current?.[0] === a.id && current[1] === b.id) passedCurrent = true;
            }
        }
    }
    return first;
}

export function canCoverCandidates(item: PdfCandidate, others: PdfCandidate[]) {
    return (
        item.review_kind === "manual" &&
        item.regions.length === 1 &&
        others.every((other) =>
            other.regions.every((b) => {
                const a = item.regions[0];
                return a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];
            }),
        )
    );
}

/** Editing or undoing a covering decision restores its children for explicit review. */
export function changePdfCandidate(items: PdfCandidate[], updated: PdfCandidate): PdfCandidate[] {
    return items.map((item) =>
        item.id === updated.id
            ? { ...updated, merged_into: undefined }
            : item.merged_into === updated.id
              ? { ...item, decision: "pending", merged_into: undefined }
              : item,
    );
}

export function applyPdfDecision(
    items: PdfCandidate[],
    id: string,
    decision: PdfCandidate["decision"],
    merge = false,
): PdfCandidate[] {
    const item = items.find((c) => c.id === id)!;
    if (decision !== "accepted") return changePdfCandidate(items, { ...item, decision });
    const others = overlappingCandidates(item, items);
    if (others.length && (!merge || !canCoverCandidates(item, others)))
        throw new Error("pdf_region_conflict");
    const covered = new Set(others.map((c) => c.id));
    return items.map((c) =>
        c.id === id
            ? { ...c, decision, merged_into: undefined }
            : covered.has(c.id) || (c.merged_into && covered.has(c.merged_into))
              ? { ...c, decision: "accepted", merged_into: id }
              : c,
    );
}

/** Preserve explicit decisions and leave intersecting regions for individual review. */
export function acceptPendingPdfCandidates(items: PdfCandidate[]): PdfCandidate[] {
    return items.map((item) =>
        item.decision === "pending" &&
        !item.merged_into &&
        !overlappingCandidates(item, items).length
            ? { ...item, decision: "accepted" }
            : item,
    );
}

/** Text is descriptive only; source pixels, never character offsets, define the mask. */
export function regionText(page: PdfPage, box: Box): string {
    return (page.words ?? [])
        .filter(
            (word) =>
                Math.min(box[2], word.box[2]) > Math.max(box[0], word.box[0]) &&
                Math.min(box[3], word.box[3]) > Math.max(box[1], word.box[1]),
        )
        .toSorted((a, b) => a.line - b.line || a.box[0] - b.box[0])
        .map((w) => w.text)
        .join(" ");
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
