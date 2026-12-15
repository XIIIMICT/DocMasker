"use client";

import { useState } from "react";

import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { Button } from "@/shared/ui/button";

import { AcceptedProposalsToggle } from "./accepted-proposals-toggle";
import { deriveEntities, type MaskedEntity } from "./corrections";
import type { useMaskerWorkflow } from "./use-masker-workflow";
import { XlsxRangeEditor } from "./xlsx-range-editor";

type TextReview = Pick<
    ReturnType<typeof useMaskerWorkflow>,
    | "input"
    | "inputTextRef"
    | "corrections"
    | "correctionBaseline"
    | "selection"
    | "textReviewDecisions"
    | "decideTextOccurrences"
    | "onInputSelect"
    | "onAddEntity"
    | "onChangeRange"
    | "error"
>;

export function TextFileReview({ review }: { review: TextReview }) {
    const [active, setActive] = useState<string | null>(null);
    const [expanded, setExpanded] = useState(false);
    const [editing, setEditing] = useState(false);
    const [manualLabel, setManualLabel] = useState(LABEL_CATALOGUE[0]?.id ?? "person");
    const [original] = useState(() => {
        const baseline = review.correctionBaseline;
        const captured = baseline
            ? deriveEntities(review.input, baseline.result, baseline.keys)
            : null;
        return new Map((captured ?? []).map((item) => [item.id, item]));
    });
    const [notice, setNotice] = useState("");
    const candidates = review.corrections ?? [];
    const decisions = review.textReviewDecisions;
    const pending = candidates.filter((item) => !(item.id in decisions));
    const selected = candidates.find((item) => item.id === active) ?? pending[0];

    function key(item: MaskedEntity) {
        const first = original.get(item.id);
        const exact =
            first?.start === item.start &&
            first.end === item.end &&
            first.label === item.label &&
            first.value === item.value;
        return JSON.stringify(
            exact && item.label !== "amount" ? [item.label, item.value] : [item.id],
        );
    }

    const acceptedGroups = new Map<string, { first: MaskedEntity; count: number }>();
    for (const item of candidates) {
        if (!decisions[item.id]) continue;
        const id = key(item);
        const group = acceptedGroups.get(id);
        if (group) group.count++;
        else acceptedGroups.set(id, { first: item, count: 1 });
    }
    const repeats = selected ? candidates.filter((item) => key(item) === key(selected)) : [];
    function focus(item: MaskedEntity) {
        setActive(item.id);
        review.inputTextRef.current?.focus();
        review.inputTextRef.current?.setSelectionRange(item.start, item.end);
        review.onInputSelect(item.start, item.end);
    }
    function decide(accepted: boolean | null) {
        review.decideTextOccurrences(
            repeats.map((item) => item.id),
            accepted,
        );
        setActive(null);
    }
    function add() {
        setNotice(
            review.onAddEntity(manualLabel)
                ? ""
                : "Выделенный фрагмент пересекается с другой маской.",
        );
    }

    return (
        <section
            className="bg-surface flex min-h-0 flex-col gap-3 overflow-auto rounded-xl p-3"
            aria-label="Рецензия TXT"
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p aria-live="polite">
                    Осталось решений: {pending.length} из {candidates.length}
                </p>
                {pending.length > 0 && (
                    <Button
                        variant="secondary"
                        onPress={() =>
                            review.decideTextOccurrences(
                                pending.map((item) => item.id),
                                true,
                            )
                        }
                    >
                        Принять всё ({pending.length})
                    </Button>
                )}
            </div>
            {acceptedGroups.size > 0 && (
                <div className="review-accepted-stack">
                    <AcceptedProposalsToggle
                        count={acceptedGroups.size}
                        expanded={expanded}
                        onToggle={() => setExpanded(!expanded)}
                    />
                    {expanded && (
                        <ul className="max-h-64 overflow-auto">
                            {Array.from(acceptedGroups.values(), ({ first, count }) => (
                                <li key={first.id}>
                                    <button
                                        className="w-full p-2 text-left"
                                        onClick={() => focus(first)}
                                    >
                                        {first.value}
                                        <span className="text-muted block text-xs">
                                            Принято вхождений: {count}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
            {selected && (
                <article className="border-border space-y-2 rounded-xl border p-3">
                    <p className="text-muted text-sm">
                        {LABEL_CATALOGUE.find((item) => item.id === selected.label)?.title}
                    </p>
                    <p className="[overflow-wrap:anywhere] whitespace-pre-wrap">
                        {review.input.slice(Math.max(0, selected.start - 75), selected.start)}
                        <mark>{selected.value}</mark>
                        {review.input.slice(selected.end, selected.end + 75)}
                    </p>
                    {repeats.length > 1 && (
                        <p className="text-muted text-sm">
                            Вхождений в документе: {repeats.length}. Решение применяется ко всем.
                        </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                        <Button onPress={() => decide(true)}>Принять</Button>
                        <Button variant="secondary" onPress={() => decide(false)}>
                            Отклонить
                        </Button>
                        <Button variant="tertiary" onPress={() => setEditing(true)}>
                            Изменить фрагмент
                        </Button>
                        {selected.id in decisions && (
                            <Button variant="tertiary" onPress={() => decide(null)}>
                                Отменить решение
                            </Button>
                        )}
                    </div>
                </article>
            )}
            {editing && selected && (
                <EditTextRange
                    input={review.input}
                    candidates={candidates}
                    selected={selected}
                    onChangeRange={review.onChangeRange}
                    onClose={() => setEditing(false)}
                />
            )}
            <details>
                <summary>Предложения и сохранённые решения</summary>
                <ul className="max-h-64 overflow-auto">
                    {candidates
                        .filter((item) => !decisions[item.id])
                        .map((item) => (
                            <li key={item.id}>
                                <button className="p-2 text-left" onClick={() => focus(item)}>
                                    {decisions[item.id] === false ? "×" : "○"} {item.value}
                                </button>
                            </li>
                        ))}
                </ul>
            </details>
            {review.selection && review.selection.start < review.selection.end && (
                <div className="flex flex-wrap items-center gap-2">
                    <label>
                        Тип данных{" "}
                        <select
                            value={manualLabel}
                            onChange={(event) => setManualLabel(event.target.value)}
                        >
                            {LABEL_CATALOGUE.map(({ id, title }) => (
                                <option key={id} value={id}>
                                    {title}
                                </option>
                            ))}
                        </select>
                    </label>
                    <Button variant="secondary" onPress={add}>
                        Добавить маску
                    </Button>
                </div>
            )}
            {(notice || review.error) && (
                <p role="alert" className="text-danger">
                    {notice || review.error}
                </p>
            )}
        </section>
    );
}

function EditTextRange({
    input,
    candidates,
    selected,
    onChangeRange,
    onClose,
}: {
    input: string;
    candidates: MaskedEntity[];
    selected: MaskedEntity;
    onChangeRange: TextReview["onChangeRange"];
    onClose: () => void;
}) {
    const offset = Math.max(0, selected.start - 200);
    const context = input.slice(offset, selected.end + 200);
    const codePoints = Array.from(context);
    const toCodePoints = (pos: number) => Array.from(context.slice(0, pos - offset)).length;
    const neighbors = candidates
        .filter(
            (item) =>
                item.id !== selected.id &&
                item.end > offset &&
                item.start < offset + context.length,
        )
        .map((item) => ({
            start: toCodePoints(Math.max(offset, item.start)),
            end: toCodePoints(Math.min(offset + context.length, item.end)),
        }));
    return (
        <XlsxRangeEditor
            value={context}
            range={{ start: toCodePoints(selected.start), end: toCodePoints(selected.end) }}
            neighbors={neighbors}
            onSave={({ start, end }) => {
                if (
                    onChangeRange(
                        selected.id,
                        offset + codePoints.slice(0, start).join("").length,
                        offset + codePoints.slice(0, end).join("").length,
                    )
                )
                    onClose();
            }}
            onClose={onClose}
        />
    );
}
