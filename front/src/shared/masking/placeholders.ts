import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import type { LabelId } from "@/shared/api/labels.generated";

const KNOWN_LABELS: ReadonlySet<string> = new Set(LABEL_CATALOGUE.map(({ id }) => id));

export interface ParsedPlaceholder {
    label: LabelId;
    index: string;
}

export function isLabelId(value: string): value is LabelId {
    return KNOWN_LABELS.has(value);
}

/** Parse a marker using its final underscore as the label/index boundary. */
export function parsePlaceholder(value: string): ParsedPlaceholder | null {
    if (!value.startsWith("[") || !value.endsWith("]")) return null;
    const body = value.slice(1, -1);
    const separator = body.lastIndexOf("_");
    if (separator <= 0) return null;

    const rawLabel = body.slice(0, separator);
    const index = body.slice(separator + 1);
    if (!/^[A-Z][A-Z0-9_]*$/.test(rawLabel) || !/^[1-9]\d*$/.test(index)) return null;

    const rawLabelLower = rawLabel.toLowerCase();
    if (!isLabelId(rawLabelLower)) return null;
    const label = rawLabelLower;
    return { label, index };
}

/** Candidate markers are filtered through `parsePlaceholder` before use. */
export const PLACEHOLDER_CANDIDATE = /\[[A-Z][A-Z0-9_]*_[1-9]\d*\]/g;
