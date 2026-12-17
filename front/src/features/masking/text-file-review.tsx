"use client";

import { Button, Input, TextArea } from "@heroui/react";
import { Check, NavArrowLeft, NavArrowRight, Search } from "iconoir-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { LABEL_CATALOGUE, type LabelId } from "@/shared/api/labels.generated";
import { isLabelId } from "@/shared/masking/placeholders";

import type { MaskedEntity, TextRange } from "./corrections";
import {
    decide,
    editRange,
    repeatedIds,
    resetReview,
    sourceRange,
    type Decision,
    type TextReview,
} from "./text-review";

interface ReviewProps {
    input: string;
    draft: TextReview;
    onDraftChange: (draft: TextReview) => void;
    onApply: (draft: TextReview) => boolean;
}

const labelTitles = new Map(LABEL_CATALOGUE.map(({ id, title }) => [id, title]));

/** Decisions remain a private draft until the entire result and its keys can be replaced together. */
export function TextFileReview({
    input,
    draft,
    onDraftChange,
    onApply,
    onClose,
    fileName,
}: ReviewProps & { onClose: () => void; fileName: string | null }) {
    const heading = useRef<HTMLHeadingElement>(null);
    const summary = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        heading.current?.focus();
    }, []);
    const [active, setActive] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [selection, setSelection] = useState<TextRange | null>(null);
    const [label, setLabel] = useState<LabelId | null>(null);
    const [notice, setNotice] = useState("");
    const source = useRef<HTMLTextAreaElement>(null);
    const { candidates, decisions } = draft;
    const filtered = useMemo(() => {
        const search = query.trim().toLowerCase();
        if (!search) return candidates;
        return candidates.filter(
            (item) =>
                item.value.toLowerCase().includes(search) ||
                labelTitles.get(item.label)?.toLowerCase().includes(search),
        );
    }, [candidates, query]);
    const pending = filtered.filter((item) => !decisions.has(item.id));
    const selected = filtered.find((item) => item.id === active) ?? pending[0] ?? filtered[0];
    const position = selected ? filtered.indexOf(selected) : -1;
    const repeats = useMemo(
        () => (selected ? repeatedIds(draft, selected) : []),
        [draft, selected],
    );
    const category = label ?? selected?.label ?? "person";
    const remaining = candidates.length - decisions.size;
    const accepted = [...decisions.values()].filter((value) => value === "accepted").length;
    const rejected = decisions.size - accepted;

    function change(next: TextReview, id: string | null = null) {
        onDraftChange(next);
        setActive(id);
        setLabel(null);
        setNotice("");
        setSelection(null);
    }

    function decidePending(decision: Decision) {
        change(
            decide(
                draft,
                pending.map((item) => item.id),
                decision,
            ),
        );
        // Once the last action disappears, leave keyboard focus inside the workspace.
        summary.current?.focus();
    }

    function choose(item: MaskedEntity | undefined) {
        if (!item) return;
        setActive(item.id);
        setLabel(null);
        setNotice("");
        setSelection(null);
    }

    function highlight(range: TextRange) {
        const area = source.current;
        if (!area) return;
        const from = input.slice(0, range.start).replaceAll("\r\n", "\n").length;
        const length = input.slice(range.start, range.end).replaceAll("\r\n", "\n").length;
        area.focus();
        area.setSelectionRange(from, from + length);
        setSelection(range);
        setNotice("");
    }

    function findInSource() {
        const area = source.current;
        if (!area || !query.trim()) return;
        const literal = query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const pattern = new RegExp(literal, "giu");
        pattern.lastIndex = area.selectionEnd;
        // A failed global match resets lastIndex, so the next search wraps to the start.
        const match = pattern.exec(area.value) ?? pattern.exec(area.value);
        if (!match) {
            setSelection(null);
            setNotice("В исходном тексте совпадений нет.");
            return;
        }
        highlight(sourceRange(input, match.index, match.index + match[0].length));
    }

    function edit(replace: boolean) {
        const range = selection ?? (replace ? selected : null);
        if (!range || (replace && !selected)) return;
        const next = editRange(draft, input, range, category, replace ? selected?.id : undefined);
        if (!next) {
            setNotice("Выберите непустой фрагмент без пересечений с другими масками и метками.");
            return;
        }
        setQuery("");
        change(next, next.candidates.find((item) => item.start === range.start)?.id);
    }

    function apply() {
        if (remaining > 0) return;
        if (onApply(draft)) onClose();
        else setNotice("Не удалось сверить замены с исходным текстом. Проверьте границы и метки.");
    }

    return (
        <div
            className="text-review"
            role="region"
            aria-label="Проверка замен"
            onKeyDown={(event) => {
                if (event.key === "Escape" && !event.defaultPrevented) {
                    event.preventDefault();
                    onClose();
                }
            }}
        >
            <header className="text-review__heading">
                <h1 ref={heading} tabIndex={-1}>
                    {fileName ?? "Проверка замен"}
                </h1>
                {fileName ? <span>TXT · Проверка замен</span> : null}
            </header>
            <div className="text-review__body">
                <div className="text-review__summary">
                    <span role="status" ref={summary} tabIndex={-1}>
                        Осталось проверить {remaining} из {candidates.length}
                    </span>
                    <progress
                        aria-label="Проверено фрагментов"
                        value={decisions.size}
                        max={Math.max(1, candidates.length)}
                    />
                    <span>
                        Принято {accepted} · Отклонено {rejected}
                    </span>
                </div>
                <div className="text-review__grid">
                    <section className="text-review__column" aria-label="Оригинал">
                        <h2>Оригинал</h2>
                        <div className="text-review__row">
                            <Input
                                aria-label="Поиск по тексту и типу данных"
                                placeholder="Поиск по тексту и типу данных"
                                type="search"
                                value={query}
                                onChange={(event) => {
                                    setQuery(event.target.value);
                                    setActive(null);
                                    setLabel(null);
                                    setNotice("");
                                }}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") findInSource();
                                }}
                            />
                            <Button
                                isIconOnly
                                variant="secondary"
                                aria-label="Найти в исходном тексте"
                                isDisabled={!query.trim()}
                                onPress={findInSource}
                            >
                                <Search aria-hidden="true" />
                            </Button>
                        </div>
                        <TextArea
                            ref={source}
                            aria-label="Исходный текст"
                            readOnly
                            value={input}
                            onSelect={(event) => {
                                const { selectionStart, selectionEnd } = event.currentTarget;
                                setSelection(
                                    selectionEnd > selectionStart
                                        ? sourceRange(input, selectionStart, selectionEnd)
                                        : null,
                                );
                                setNotice("");
                            }}
                        />
                        <p className="text-review__hint">
                            Выделите фрагмент в оригинале, чтобы добавить маску или изменить границы
                            текущей.
                        </p>
                        <label className="text-review__row">
                            Тип данных
                            <select
                                value={category}
                                onChange={(event) => {
                                    if (isLabelId(event.target.value)) setLabel(event.target.value);
                                }}
                            >
                                {LABEL_CATALOGUE.map(({ id, title }) => (
                                    <option value={id} key={id}>
                                        {title}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <div className="text-review__actions">
                            <Button
                                size="sm"
                                variant="secondary"
                                isDisabled={!selection}
                                onPress={() => edit(false)}
                            >
                                Добавить маску
                            </Button>
                            <Button
                                size="sm"
                                variant="tertiary"
                                isDisabled={
                                    !selected || (!selection && category === selected.label)
                                }
                                onPress={() => edit(true)}
                            >
                                {selection ? "Изменить границы" : "Изменить тип"}
                            </Button>
                        </div>
                    </section>
                    <section className="text-review__column" aria-label="Предложенные замены">
                        <h2>Предложенные замены</h2>
                        <div className="text-review__row">
                            <strong>
                                {filtered.length
                                    ? `Фрагмент ${position + 1} из ${filtered.length}`
                                    : "Фрагменты"}
                            </strong>
                            <Button
                                size="sm"
                                variant="tertiary"
                                isIconOnly
                                aria-label="Предыдущий фрагмент"
                                isDisabled={position <= 0}
                                onPress={() => choose(filtered[position - 1])}
                            >
                                <NavArrowLeft aria-hidden="true" />
                            </Button>
                            <Button
                                size="sm"
                                variant="tertiary"
                                isIconOnly
                                aria-label="Следующий фрагмент"
                                isDisabled={position >= filtered.length - 1}
                                onPress={() => choose(filtered[position + 1])}
                            >
                                <NavArrowRight aria-hidden="true" />
                            </Button>
                        </div>
                        {selected ? (
                            <Proposal
                                input={input}
                                selected={selected}
                                decision={decisions.get(selected.id)}
                                repeats={repeats.length}
                                onShow={() => highlight(selected)}
                                onDecision={(value) => change(decide(draft, repeats, value))}
                            />
                        ) : (
                            <p className="text-review__hint">
                                {candidates.length
                                    ? "По запросу нет предложенных замен."
                                    : "Автоматических замен нет. Можно добавить маски вручную."}
                            </p>
                        )}
                        {pending.length > 0 ? (
                            <div className="text-review__actions">
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onPress={() => decidePending("accepted")}
                                >
                                    {query.trim() ? "Принять найденные" : "Принять все"} (
                                    {pending.length})
                                </Button>
                                <Button
                                    variant="tertiary"
                                    size="sm"
                                    onPress={() => decidePending("rejected")}
                                >
                                    {query.trim() ? "Отклонить найденные" : "Отклонить все"} (
                                    {pending.length})
                                </Button>
                            </div>
                        ) : null}
                        <p className="text-review__hint">
                            Отклонённые фрагменты останутся в тексте без маски. Изменения попадут в
                            результат и ключи после подтверждения.
                        </p>
                    </section>
                </div>
                {notice ? (
                    <p role="alert" className="text-review__notice">
                        {notice}
                    </p>
                ) : null}
            </div>
            <footer className="text-review__footer">
                <Button
                    variant="ghost"
                    onPress={() => {
                        setQuery("");
                        change(resetReview(draft));
                    }}
                >
                    Сбросить правки
                </Button>
                <Button variant="tertiary" onPress={onClose}>
                    Отмена
                </Button>
                <Button variant="primary" isDisabled={remaining > 0} onPress={apply}>
                    <Check aria-hidden="true" />
                    {accepted || remaining
                        ? fileName
                            ? "Подтвердить документ"
                            : "Применить замены"
                        : "Оставить без замен"}
                </Button>
            </footer>
        </div>
    );
}

function Proposal({
    input,
    selected,
    decision,
    repeats,
    onShow,
    onDecision,
}: {
    input: string;
    selected: MaskedEntity;
    decision: Decision | undefined;
    repeats: number;
    onShow: () => void;
    onDecision: (decision: Decision | null) => void;
}) {
    const { start, end, value, label } = selected;
    return (
        <article className="text-review__proposal">
            <div className="text-review__row">
                <strong>{labelTitles.get(label)}</strong>
                <span>
                    {decision === "accepted"
                        ? "Принято"
                        : decision === "rejected"
                          ? "Отклонено"
                          : "На проверке"}
                </span>
            </div>
            <p className="text-review__context">
                {start > 85 ? "…" : ""}
                {input.slice(Math.max(0, start - 85), start)}
                <mark>{value}</mark>
                {input.slice(end, end + 85)}
                {end + 85 < input.length ? "…" : ""}
            </p>
            {repeats > 1 ? (
                <p className="text-review__hint">Решение затронет все совпадения ({repeats}).</p>
            ) : null}
            <div className="text-review__actions">
                <Button
                    variant="primary"
                    size="sm"
                    isDisabled={decision === "accepted"}
                    onPress={() => onDecision("accepted")}
                >
                    Принять
                </Button>
                <Button
                    variant="secondary"
                    size="sm"
                    isDisabled={decision === "rejected"}
                    onPress={() => onDecision("rejected")}
                >
                    Отклонить
                </Button>
                <Button variant="ghost" size="sm" onPress={onShow}>
                    Показать в тексте
                </Button>
                {decision ? (
                    <Button variant="ghost" size="sm" onPress={() => onDecision(null)}>
                        Отменить решение
                    </Button>
                ) : null}
            </div>
        </article>
    );
}
