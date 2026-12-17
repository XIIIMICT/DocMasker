/**
 * Client-side manual correction of masked entities.
 *
 * The backend deliberately never sends raw spans (F-09), so the entity list is
 * reconstructed by aligning the masked text with the original input and the
 * value-only keys file. After that the list is the single source of truth:
 * every correction rewrites both the result text and the keys file from the
 * untouched original, using the same rules as the backend (document-order
 * numbering, exact-value deduplication, Russian section titles).
 */

import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import type { LabelId } from "@/shared/api/labels.generated";
import { keyEntries, type MaskStatsPayload } from "@/shared/api/mask";
import { statsFromAggregate } from "@/shared/mask-stats";
import type { MaskStats } from "@/shared/mask-stats";
import { isLabelId, parsePlaceholder, PLACEHOLDER_CANDIDATE } from "@/shared/masking/placeholders";

export interface MaskedEntity {
    /** Stable occurrence id (each repeated value gets its own entity). */
    id: string;
    /** Lowercase label id from the generated catalogue. */
    label: LabelId;
    /** The exact original fragment this entity masks. */
    value: string;
    start: number;
    end: number;
}

export interface CorrectionSnapshot {
    result: string;
    keys: string;
    stats: MaskStats;
}

export interface CorrectionSelection {
    start: number;
    end: number;
    text: string;
}

const INLINE_PLACEHOLDER_RE = /\[[A-Z][A-Z0-9_]*_[1-9]\d*\]/;

/**
 * Align a backend masking result with the original input. Returns `null` when
 * the result cannot be explained by plain span replacement — the UI keeps the
 * read-only result in that case instead of offering broken corrections.
 */
export function deriveEntities(input: string, result: string, keys: string): MaskedEntity[] | null {
    const values = new Map<string, { label: LabelId; value: string }>();
    for (const [placeholder, value] of keyEntries(keys)) {
        const parsed = parsePlaceholder(placeholder);
        if (parsed === null || INLINE_PLACEHOLDER_RE.test(value)) return null;
        values.set(placeholder, { label: parsed.label, value });
    }

    const tokens: Array<{ literal: string; placeholder: string | null }> = [];
    let last = 0;
    PLACEHOLDER_CANDIDATE.lastIndex = 0;
    for (const match of result.matchAll(PLACEHOLDER_CANDIDATE)) {
        const placeholder = match[0];
        if (parsePlaceholder(placeholder) === null) continue;
        const start = match.index ?? 0;
        tokens.push({ literal: result.slice(last, start), placeholder: null });
        tokens.push({ literal: "", placeholder });
        last = start + placeholder.length;
    }
    tokens.push({ literal: result.slice(last), placeholder: null });

    const entities: MaskedEntity[] = [];
    let cursor = 0;
    for (const token of tokens) {
        if (token.placeholder === null) {
            if (token.literal.length === 0) continue;
            const found = input.indexOf(token.literal, cursor);
            if (found === -1) return null;
            cursor = found + token.literal.length;
            continue;
        }
        const entry = values.get(token.placeholder);
        if (entry === undefined) return null;
        const found = input.indexOf(entry.value, cursor);
        if (found === -1) return null;
        entities.push({
            id: `e${entities.length}`,
            label: entry.label,
            value: entry.value,
            start: found,
            end: found + entry.value.length,
        });
        cursor = found + entry.value.length;
    }
    return cursor === input.length ? entities : null;
}

/**
 * Backend-compatible numbering: one counter per label in document order, with
 * identical `(label, value)` pairs sharing a placeholder.
 */
function allocateNumbers(entities: MaskedEntity[]) {
    const counters = new Map<string, number>();
    const seen = new Map<string, Map<string, number>>();
    const numbered = entities.map((entity) => {
        let perLabel = seen.get(entity.label);
        if (perLabel === undefined) {
            perLabel = new Map();
            seen.set(entity.label, perLabel);
        }
        let index = perLabel.get(entity.value);
        if (index === undefined) {
            index = (counters.get(entity.label) ?? 0) + 1;
            counters.set(entity.label, index);
            perLabel.set(entity.value, index);
        }
        return { entity, placeholder: `[${entity.label.toUpperCase()}_${index}]` };
    });
    return { numbered, counters, seen };
}

/** Placeholders currently assigned to each entity, in document order. */
export function entityPlaceholders(entities: MaskedEntity[]): string[] {
    const inDocumentOrder = [...entities].sort((a, b) => a.start - b.start);
    return allocateNumbers(inDocumentOrder).numbered.map(({ placeholder }) => placeholder);
}

/**
 * Rebuild the masked text, keys and stats from the original input and the
 * corrected entity list. Invalid or overlapping entities are dropped, so the
 * produced keys file always passes both validators.
 */
export function remask(input: string, entities: MaskedEntity[]): CorrectionSnapshot {
    const valid = entities
        .filter(
            (entity) =>
                isLabelId(entity.label) &&
                entity.value.length > 0 &&
                entity.start >= 0 &&
                entity.end <= input.length &&
                entity.start < entity.end &&
                input.slice(entity.start, entity.end) === entity.value,
        )
        .sort((a, b) => a.start - b.start || a.end - b.end);
    const kept: MaskedEntity[] = [];
    for (const entity of valid) {
        if (kept.some((other) => entity.start < other.end && other.start < entity.end)) continue;
        kept.push(entity);
    }

    const { numbered, counters, seen } = allocateNumbers(kept);

    let result = input;
    for (let index = numbered.length - 1; index >= 0; index--) {
        const item = numbered[index];
        if (item === undefined) continue;
        const { entity, placeholder } = item;
        result = result.slice(0, entity.start) + placeholder + result.slice(entity.end);
    }

    // JSON.stringify produces a YAML 1.2-compatible double-quoted scalar; the
    // frontend's minimal reader unescapes it with JSON.parse.
    const lines = ["Профиль: russian-default"];
    for (const { id, title } of LABEL_CATALOGUE) {
        const perLabel = seen.get(id);
        if (perLabel === undefined || perLabel.size === 0) continue;
        const ordered = [...perLabel.entries()].sort((a, b) => a[1] - b[1]);
        lines.push(`${title}:`);
        for (const [value] of ordered) lines.push(`  - ${JSON.stringify(value)}`);
    }
    const keys = `${lines.join("\n")}\n`;

    const stats: MaskStatsPayload = {
        total: kept.length,
        occurrences_by_label: Object.fromEntries(counters),
        unique_by_label: Object.fromEntries(
            [...seen].map(([label, values]) => [label, values.size]),
        ),
    };
    return { result, keys, stats: statsFromAggregate(stats) };
}

/** Change the type of one entity. */
export function withLabel(entities: MaskedEntity[], id: string, label: LabelId): MaskedEntity[] {
    if (!LABEL_CATALOGUE.some(({ id: known }) => known === label)) return entities;
    return entities.map((entity) => (entity.id === id ? { ...entity, label } : entity));
}

/** Unmask one entity (drop it from the list and the keys file). */
export function withoutEntity(entities: MaskedEntity[], id: string): MaskedEntity[] {
    return entities.filter((entity) => entity.id !== id);
}

/** Keep a selected range within the input and clear of other entities. */
function clampSpan(
    entities: MaskedEntity[],
    excludedId: string | null,
    start: number,
    end: number,
    inputLength: number,
): { start: number; end: number } | null {
    const from = Math.max(0, Math.min(start, inputLength));
    const to = Math.max(0, Math.min(end, inputLength));
    if (from >= to) return null;
    for (const entity of entities) {
        if (entity.id === excludedId) continue;
        if (from < entity.end && entity.start < to) return null;
    }
    return { start: from, end: to };
}

/** Replace the original fragment masked by one entity with a new selection. */
export function moveEntity(
    entities: MaskedEntity[],
    input: string,
    id: string,
    start: number,
    end: number,
): MaskedEntity[] | null {
    const target = entities.find((entity) => entity.id === id);
    if (target === undefined) return null;
    const span = clampSpan(entities, id, start, end, input.length);
    if (span === null) return null;
    return entities.map((entity) =>
        entity.id === id
            ? { ...entity, ...span, value: input.slice(span.start, span.end) }
            : entity,
    );
}

export interface TextRange {
    start: number;
    end: number;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

function isWord(char: string | undefined): boolean {
    return char !== undefined && WORD_CHAR.test(char);
}

/** Extend the start to include one more word from the original text. */
export function expandWordLeft(input: string | readonly string[], range: TextRange): TextRange {
    let start = range.start;
    while (start > 0 && !isWord(input[start - 1])) start--;
    if (start <= 0) return range;
    while (start > 0 && isWord(input[start - 1])) start--;
    return { start, end: range.end };
}

/** Extend the end to include one more word from the original text. */
export function expandWordRight(input: string | readonly string[], range: TextRange): TextRange {
    let end = range.end;
    while (end < input.length && !isWord(input[end])) end++;
    if (end >= input.length) return range;
    while (end < input.length && isWord(input[end])) end++;
    return { start: range.start, end };
}

/** Drop the leftmost word; keep the range unchanged when only one word remains. */
export function shrinkWordLeft(input: string | readonly string[], range: TextRange): TextRange {
    let start = range.start;
    while (start < range.end && !isWord(input[start])) start++;
    while (start < range.end && isWord(input[start])) start++;
    while (start < range.end && !isWord(input[start])) start++;
    return start >= range.end ? range : { start, end: range.end };
}

/** Drop the rightmost word; keep the range unchanged when only one word remains. */
export function shrinkWordRight(input: string | readonly string[], range: TextRange): TextRange {
    let end = range.end;
    while (end > range.start && !isWord(input[end - 1])) end--;
    while (end > range.start && isWord(input[end - 1])) end--;
    while (end > range.start && !isWord(input[end - 1])) end--;
    return end <= range.start ? range : { start: range.start, end };
}

/** Union of the current fragment and a freshly selected one. */
export function mergeRanges(first: TextRange, second: TextRange): TextRange {
    return {
        start: Math.min(first.start, second.start),
        end: Math.max(first.end, second.end),
    };
}

/** Mask a freshly selected fragment. Returns `null` when it overlaps another. */
export function addEntity(
    entities: MaskedEntity[],
    input: string,
    start: number,
    end: number,
    label: LabelId,
): MaskedEntity[] | null {
    if (!LABEL_CATALOGUE.some(({ id: known }) => known === label)) return null;
    const span = clampSpan(entities, null, start, end, input.length);
    if (span === null) return null;
    const nextId =
        entities.reduce((max, entity) => {
            const numeric = Number(entity.id.replace(/^e/, ""));
            return Number.isFinite(numeric) ? Math.max(max, numeric) : max;
        }, -1) + 1;
    return [
        ...entities,
        {
            id: `e${nextId}`,
            label,
            value: input.slice(span.start, span.end),
            ...span,
        },
    ];
}
