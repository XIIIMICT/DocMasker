import type { LabelId } from "@/shared/api/labels.generated";
import { keyEntries, validateKeysYaml, type MaskResponse } from "@/shared/api/mask";
import { statsFromAggregate } from "@/shared/mask-stats";
import { parsePlaceholder, PLACEHOLDER_CANDIDATE } from "@/shared/masking/placeholders";

import {
    addEntity,
    deriveEntities,
    moveEntity,
    remask,
    withLabel,
    type CorrectionSnapshot,
    type MaskedEntity,
    type TextRange,
} from "./corrections";

export type Decision = "accepted" | "rejected";

export interface TextReview {
    original: MaskedEntity[];
    candidates: MaskedEntity[];
    decisions: ReadonlyMap<string, Decision>;
    confirmed: boolean;
}

export function startReview(input: string, response: MaskResponse): TextReview | null {
    if (response.keys && validateKeysYaml(response.keys)) return null;
    const original = deriveEntities(input, response.text, response.keys);
    if (!original || original.length !== response.stats.total) return null;
    const check = remask(input, original);
    if (check.result !== response.text || check.stats.total !== original.length) return null;
    const expected = new Map(keyEntries(check.keys));
    const received = keyEntries(response.keys);
    if (received.length !== expected.size || received.some(([k, v]) => expected.get(k) !== v))
        return null;
    return { original, candidates: original, decisions: new Map(), confirmed: false };
}

/** Reconstruct only in memory. Inserted values must never become further replacements. */
export function restoreReviewInput(result: string, keys: string): string {
    const values = new Map(keyEntries(keys));
    return result.replace(PLACEHOLDER_CANDIDATE, (token) => values.get(token) ?? token);
}

export function textMaskResult(input: string, response: MaskResponse, isTxt: boolean) {
    const textReview = startReview(input, response);
    if (isTxt && !textReview)
        throw new Error("Не удалось сверить замены с исходным TXT. Скачивание недоступно.");
    return {
        resultProtection:
            (response as MaskResponse & { processing_profile?: "basic" | "enhanced" | "strict" })
                .processing_profile ?? "basic",
        result: response.text,
        keys: response.keys,
        stats: statsFromAggregate(response.stats),
        resultTab: "result",
        textReview,
        reviewDraft: isTxt ? textReview : null,
    };
}

export function resetReview(review: TextReview): TextReview {
    return { ...review, candidates: review.original, decisions: new Map(), confirmed: false };
}

/** Group only unchanged automatic occurrences. Amounts and manual edits are individual. */
export function repeatedIds(review: TextReview, selected: MaskedEntity): string[] {
    if (selected.label === "amount" || !review.original.includes(selected)) return [selected.id];
    const original = new Set(review.original);
    return review.candidates
        .filter(
            (entity) =>
                entity.label === selected.label &&
                entity.value === selected.value &&
                original.has(entity),
        )
        .map(({ id }) => id);
}

export function decide(review: TextReview, ids: string[], decision: Decision | null): TextReview {
    const decisions = new Map(review.decisions);
    for (const id of ids) {
        if (decision === null) decisions.delete(id);
        else decisions.set(id, decision);
    }
    return { ...review, decisions, confirmed: false };
}

/** DOM textareas fold CRLF to LF. Preserve the actual file offsets and line endings. */
export function sourceRange(input: string, start: number, end: number): TextRange {
    if (!input.includes("\r\n")) return { start, end };
    let from = start;
    let to = end;
    for (let i = input.indexOf("\r\n"); i >= 0 && i < to; i = input.indexOf("\r\n", i + 2)) {
        if (i < from) from++;
        to++;
    }
    return { start: from, end: to };
}

function isValidRange(input: string, { start, end }: TextRange) {
    if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        end > input.length ||
        start >= end ||
        !input.slice(start, end).trim()
    )
        return false;
    // Native selections can be set programmatically in the middle of a surrogate pair.
    for (const edge of [start, end]) {
        if ((input.codePointAt(edge - 1) ?? 0) > 0xffff) return false;
    }
    for (const match of input.matchAll(PLACEHOLDER_CANDIDATE)) {
        if (match.index >= end) break;
        if (parsePlaceholder(match[0]) && match.index + match[0].length > start) return false;
    }
    return true;
}

export function editRange(
    review: TextReview,
    input: string,
    range: TextRange,
    label: LabelId,
    replaceId?: string,
): TextReview | null {
    if (!isValidRange(input, range)) return null;
    const { start, end } = range;
    const changed =
        replaceId === undefined
            ? addEntity(review.candidates, input, start, end, label)
            : moveEntity(review.candidates, input, replaceId, start, end);
    if (!changed) return null;
    const id = replaceId ?? changed.at(-1)?.id;
    if (!id) return null;
    const candidates = withLabel(changed, id, label).sort((a, b) => a.start - b.start);
    return decide({ ...review, candidates }, [id], "accepted");
}

/** Fail closed on stale ranges, overlaps and literal markers introduced by renumbering. */
export function confirmReview(input: string, review: TextReview): CorrectionSnapshot | null {
    const accepted: MaskedEntity[] = [];
    for (const entity of review.candidates) {
        const decision = review.decisions.get(entity.id);
        if (!decision) return null;
        if (decision === "accepted") accepted.push(entity);
    }
    const snapshot = remask(input, accepted);
    if (
        snapshot.stats.total !== accepted.length ||
        (snapshot.keys && validateKeysYaml(snapshot.keys)) ||
        restoreReviewInput(snapshot.result, snapshot.keys) !== input
    )
        return null;
    return snapshot;
}
