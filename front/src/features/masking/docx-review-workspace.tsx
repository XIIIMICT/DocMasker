"use client";

import { Button } from "@heroui/react";
import { useEffect, useMemo, useState } from "react";

import {
    expandWordLeft,
    expandWordRight,
    shrinkWordLeft,
    shrinkWordRight,
} from "@/features/masking/corrections";
import type { DocxReviewProposal, DocxReviewState } from "@/features/masking/types";
import type { ReviewTextSelection } from "@/shared/api/docx-review";
import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { DocxViewer, type DocxReviewHighlight } from "@/shared/ui/docx-viewer";
import { disabledProps } from "@/shared/ui/panes";

function proposalLocation(item: DocxReviewProposal): string {
    const section =
        item.category === "main_document"
            ? "Основной текст"
            : item.category === "headers_footers"
              ? "Колонтитулы"
              : item.category === "footnotes"
                ? "Сноски"
                : item.category === "endnotes"
                  ? "Концевые сноски"
                  : item.category === "comments"
                    ? "Комментарии"
                    : "Документ";
    return item.paragraph_index === null
        ? section
        : `${section} · абзац ${item.paragraph_index + 1}`;
}

export function DocxReviewWorkspace({
    file,
    resultFile,
    onPrepare,
    review,
    busy,
    error,
    surfaceRef,
    onIncludeAmounts,
    onStart,
    onSelect,
    onEdit,
    onFilter,
    onDecision,
    onRange,
    onMerge,
    onAcceptVisible,
    onManualAdd,
    onCancel,
}: {
    file: File;
    resultFile: Blob | null;
    onPrepare: () => void;
    review: DocxReviewState;
    busy: boolean;
    error: string | null;
    surfaceRef: React.RefObject<HTMLDivElement | null>;
    onIncludeAmounts: (include: boolean) => void;
    onStart: () => void;
    onSelect: (id: string) => void;
    onEdit: (id: string) => void;
    onFilter: (filter: string) => void;
    onDecision: (id: string, decision: "accepted" | "rejected") => void;
    onRange: (id: string, start: number, end: number) => void;
    onMerge: (id: string, otherId: string) => void;
    onAcceptVisible: () => void;
    onManualAdd: (selection: ReviewTextSelection, label: string) => Promise<void>;
    onCancel: () => void;
}) {
    const [previewMode, setPreviewMode] = useState<"source" | "result">("source");
    const [manualMenu, setManualMenu] = useState<ReviewTextSelection | null>(null);
    const [acceptedExpanded, setAcceptedExpanded] = useState(false);
    const proposals = review.proposals;
    const selected = proposals.find((item) => item.id === review.selectedId) ?? null;
    const filtered = proposals.filter(
        (item) => review.filter === "all" || item.label === review.filter,
    );
    const accepted = filtered.filter((item) => item.decision === "accepted");
    const unresolved = filtered.filter((item) => item.decision !== "accepted");
    const featuredPending =
        unresolved.find((item) => item.id === review.selectedId && item.decision === "pending") ??
        unresolved.find((item) => item.decision === "pending") ??
        null;
    const orderedUnresolved = featuredPending
        ? [featuredPending, ...unresolved.filter((item) => item.id !== featuredPending.id)]
        : unresolved;
    const displayed = acceptedExpanded ? [...accepted, ...orderedUnresolved] : orderedUnresolved;
    const pending = proposals.filter((item) => item.decision === "pending").length;
    const selectedIndex = selected ? proposals.findIndex((item) => item.id === selected.id) : -1;
    const showingResult = previewMode === "result";
    useEffect(() => {
        if (resultFile) setPreviewMode("result");
    }, [resultFile]);
    const highlights = useMemo<DocxReviewHighlight[]>(
        () =>
            proposals.map((item) => ({
                id: item.id,
                part: item.part,
                paragraphIndex: item.paragraph_index,
                containerText: item.container_text,
                start: item.start,
                end: item.end,
                decision: item.decision,
                selected: item.id === review.selectedId,
            })),
        [proposals, review.selectedId],
    );

    function adjust(item: DocxReviewProposal, range: { start: number; end: number }) {
        onRange(item.id, range.start, range.end);
    }

    function selectProposal(id: string) {
        if (proposals.some((item) => item.id === id && item.decision === "accepted")) {
            setAcceptedExpanded(true);
        }
        onSelect(id);
    }

    function mergeCandidate(item: DocxReviewProposal): DocxReviewProposal | undefined {
        return proposals.find(
            (other) =>
                other.id !== item.id &&
                other.part === item.part &&
                other.container_index === item.container_index &&
                other.start >= item.end &&
                /^\s+$/.test(item.container_text.slice(item.end, other.start)),
        );
    }

    return (
        <main className="docx-review" aria-label="Рецензирование маскировки DOCX">
            <section className="docx-review__document">
                <header className="docx-review__document-toolbar">
                    <div className="docx-review__preview-toggle" aria-label="Вариант предпросмотра">
                        <button
                            type="button"
                            aria-pressed={!showingResult}
                            className={!showingResult ? "is-active" : ""}
                            onClick={() => setPreviewMode("source")}
                        >
                            Оригинал с пометками
                        </button>
                        <button
                            type="button"
                            aria-pressed={showingResult}
                            className={showingResult ? "is-active" : ""}
                            onClick={() => {
                                setPreviewMode("result");
                                if (!resultFile && !busy) onPrepare();
                            }}
                        >
                            Итоговый DOCX
                        </button>
                    </div>
                    <Button size="sm" variant="ghost" onPress={onCancel}>
                        Выбрать другой файл
                    </Button>
                </header>
                {showingResult && !resultFile ? (
                    <div className="docx-review__preview-pending" role="status">
                        <strong>
                            {busy
                                ? "Формируем актуальный предпросмотр…"
                                : "Предпросмотр нужно обновить после изменения решений. Используйте кнопку над документом или вкладку «Итоговый DOCX»."}
                        </strong>
                    </div>
                ) : (
                    <DocxViewer
                        blob={showingResult && resultFile ? resultFile : file}
                        surfaceRef={surfaceRef}
                        reviewHighlights={!showingResult && review.loaded ? highlights : []}
                        onReviewSelect={showingResult ? undefined : selectProposal}
                        onManualSelection={!showingResult ? setManualMenu : undefined}
                    />
                )}
                <footer className="docx-review__document-footer">
                    {showingResult ? (
                        <span>Предпросмотр точного DOCX, который будет скачан.</span>
                    ) : review.loaded && selected ? (
                        <>
                            <Button
                                size="sm"
                                variant="secondary"
                                aria-label="Предыдущее предложение"
                                {...disabledProps(selectedIndex <= 0)}
                                onPress={() =>
                                    selectProposal(proposals[selectedIndex - 1]?.id ?? selected.id)
                                }
                            >
                                ‹
                            </Button>
                            <strong>
                                Фрагмент {selectedIndex + 1} из {proposals.length}
                            </strong>
                            <Button
                                size="sm"
                                variant="secondary"
                                aria-label="Следующее предложение"
                                {...disabledProps(selectedIndex >= proposals.length - 1)}
                                onPress={() =>
                                    selectProposal(proposals[selectedIndex + 1]?.id ?? selected.id)
                                }
                            >
                                ›
                            </Button>
                            <span className="docx-review__footer-separator" aria-hidden="true" />
                            <span className="docx-review__footer-hint">
                                Изменить фрагмент: выберите предложение справа и уточните границы.
                            </span>
                        </>
                    ) : (
                        <span>Предложения появятся здесь после проверки документа.</span>
                    )}
                </footer>
            </section>

            <aside className="docx-review__sidebar">
                {!review.loaded ? (
                    <div className="docx-review__start">
                        <span className="docx-review__step">ШАГ 1 · ПРОВЕРКА</span>
                        <h1>Проверка обезличивания</h1>
                        <p>
                            Просмотрите каждое найденное место в документе и решите, что
                            маскировать. Итоговый DOCX создастся только после проверки всех
                            предложений.
                        </p>
                        <label className="docx-review__toggle">
                            <input
                                type="checkbox"
                                checked={review.includeAmounts}
                                onChange={(event) => onIncludeAmounts(event.target.checked)}
                            />
                            <span>
                                <strong>Суммы</strong>
                                <small>
                                    Отдельная категория, включается только по вашему выбору.
                                </small>
                            </span>
                        </label>
                        {error ? (
                            <div className="docx-review__error" role="alert">
                                {error}
                            </div>
                        ) : null}
                        <Button
                            variant="primary"
                            fullWidth
                            {...disabledProps(busy)}
                            onPress={onStart}
                        >
                            {busy ? "Ищем предложения…" : "Начать проверку предложений"}
                        </Button>
                    </div>
                ) : (
                    <>
                        <div className="docx-review__list-head">
                            <div>
                                <h1>Найдено: {proposals.length}</h1>
                                <span>
                                    {pending ? `Осталось решить: ${pending}` : "Все решения готовы"}
                                </span>
                            </div>
                            <label className="docx-review__filter-label">
                                <span className="sr-only">Фильтр по типу</span>
                                <select
                                    value={review.filter}
                                    onChange={(event) => onFilter(event.target.value)}
                                >
                                    <option value="all">Все типы</option>
                                    {LABEL_CATALOGUE.map((label) => (
                                        <option value={label.id} key={label.id}>
                                            {label.title}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </div>
                        {error ? (
                            <div className="docx-review__error" role="alert">
                                {error}
                            </div>
                        ) : null}
                        <div
                            className="docx-review__cards"
                            role="list"
                            aria-label="Предложения по маскировке"
                        >
                            {accepted.length ? (
                                <div
                                    className={`review-accepted-stack${acceptedExpanded ? " is-expanded" : ""}`}
                                    role="listitem"
                                >
                                    <button
                                        type="button"
                                        className="review-accepted-stack__toggle"
                                        aria-expanded={acceptedExpanded}
                                        onClick={() => setAcceptedExpanded((expanded) => !expanded)}
                                    >
                                        <span
                                            className="review-accepted-stack__layers"
                                            aria-hidden="true"
                                        >
                                            <span />
                                            <span />
                                            <span>✓</span>
                                        </span>
                                        <span>
                                            <strong>Принято: {accepted.length}</strong>
                                            <small>
                                                {acceptedExpanded
                                                    ? "Свернуть принятые предложения"
                                                    : "Нажмите, чтобы посмотреть стопку"}
                                            </small>
                                        </span>
                                        <span
                                            className="review-accepted-stack__chevron"
                                            aria-hidden="true"
                                        >
                                            {acceptedExpanded ? "⌃" : "⌄"}
                                        </span>
                                    </button>
                                </div>
                            ) : null}
                            {displayed.map((item) => {
                                const title =
                                    LABEL_CATALOGUE.find((label) => label.id === item.label)
                                        ?.title ?? item.label;
                                const adjacent = mergeCandidate(item);
                                const range = { start: item.start, end: item.end };
                                return (
                                    <article
                                        className={`review-card review-card--${item.label} review-card--${item.decision}${item.id === review.selectedId ? " is-selected" : ""}`}
                                        key={item.id}
                                        role="listitem"
                                    >
                                        <button
                                            className="review-card__select"
                                            type="button"
                                            onClick={() => selectProposal(item.id)}
                                        >
                                            <span className="review-card__number">
                                                {proposals.indexOf(item) + 1}
                                            </span>
                                            <span className="review-card__body">
                                                <strong>{item.text}</strong>
                                                <span className="review-card__meta">
                                                    <span>{title}</span>
                                                    <span
                                                        className={`review-card__status review-card__status--${item.decision}`}
                                                    >
                                                        {item.decision === "accepted"
                                                            ? "✓ Принято"
                                                            : item.decision === "rejected"
                                                              ? "× Отклонено"
                                                              : "● На проверке"}
                                                    </span>
                                                </span>
                                            </span>
                                            <span
                                                className="review-card__chevron"
                                                aria-hidden="true"
                                            >
                                                {item.id === review.selectedId ||
                                                item.id === featuredPending?.id
                                                    ? "⌃"
                                                    : "⌄"}
                                            </span>
                                        </button>
                                        {item.id === review.selectedId ||
                                        item.id === featuredPending?.id ? (
                                            <div className="review-card__expanded">
                                                <p className="review-card__context">
                                                    {proposalLocation(item)}
                                                </p>
                                                <div className="review-card__actions">
                                                    <Button
                                                        size="sm"
                                                        variant={
                                                            item.decision === "accepted"
                                                                ? "primary"
                                                                : "secondary"
                                                        }
                                                        onPress={() =>
                                                            onDecision(item.id, "accepted")
                                                        }
                                                    >
                                                        Принять
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant={
                                                            item.decision === "rejected"
                                                                ? "danger-soft"
                                                                : "secondary"
                                                        }
                                                        onPress={() =>
                                                            onDecision(item.id, "rejected")
                                                        }
                                                    >
                                                        Отклонить
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        aria-expanded={item.editing}
                                                        onPress={() => onEdit(item.id)}
                                                    >
                                                        Изменить фрагмент
                                                    </Button>
                                                </div>
                                                {item.editing ? (
                                                    <div className="review-card__editor">
                                                        <div className="review-card__adjust-row">
                                                            <Button
                                                                size="sm"
                                                                variant="ghost"
                                                                onPress={() =>
                                                                    adjust(
                                                                        item,
                                                                        expandWordLeft(
                                                                            item.container_text,
                                                                            range,
                                                                        ),
                                                                    )
                                                                }
                                                            >
                                                                + слово слева
                                                            </Button>
                                                            <Button
                                                                size="sm"
                                                                variant="ghost"
                                                                onPress={() =>
                                                                    adjust(
                                                                        item,
                                                                        shrinkWordLeft(
                                                                            item.container_text,
                                                                            range,
                                                                        ),
                                                                    )
                                                                }
                                                            >
                                                                − слово слева
                                                            </Button>
                                                            <Button
                                                                size="sm"
                                                                variant="ghost"
                                                                onPress={() =>
                                                                    adjust(
                                                                        item,
                                                                        expandWordRight(
                                                                            item.container_text,
                                                                            range,
                                                                        ),
                                                                    )
                                                                }
                                                            >
                                                                + слово справа
                                                            </Button>
                                                            <Button
                                                                size="sm"
                                                                variant="ghost"
                                                                onPress={() =>
                                                                    adjust(
                                                                        item,
                                                                        shrinkWordRight(
                                                                            item.container_text,
                                                                            range,
                                                                        ),
                                                                    )
                                                                }
                                                            >
                                                                − слово справа
                                                            </Button>
                                                        </div>
                                                        {adjacent ? (
                                                            <Button
                                                                size="sm"
                                                                variant="secondary"
                                                                onPress={() =>
                                                                    onMerge(item.id, adjacent.id)
                                                                }
                                                            >
                                                                Объединить с «{adjacent.text}»
                                                            </Button>
                                                        ) : null}
                                                        <div className="review-card__range">
                                                            Фрагмент: «{item.text}»
                                                        </div>
                                                    </div>
                                                ) : null}
                                            </div>
                                        ) : null}
                                    </article>
                                );
                            })}
                        </div>
                        <div className="docx-review__footer-actions">
                            <Button
                                variant="secondary"
                                fullWidth
                                {...disabledProps(
                                    !filtered.some((item) => item.decision === "pending"),
                                )}
                                onPress={onAcceptVisible}
                            >
                                Принять оставшиеся предложения
                            </Button>
                            <p>
                                {pending
                                    ? resultFile
                                        ? `Осталось проверить: ${pending}. В предварительном DOCX они показаны замаскированными; отклонённые останутся исходными.`
                                        : `Осталось проверить: ${pending}. Отклонённые фрагменты сохранятся в документе.`
                                    : resultFile
                                      ? "Проверьте итоговый DOCX переключателем над документом."
                                      : "Все решения готовы. Сформируйте предпросмотр кнопкой в верхней панели."}
                            </p>
                        </div>
                    </>
                )}
            </aside>
            {manualMenu ? (
                <div
                    className="docx-review__manual-menu"
                    role="menu"
                    aria-label="Добавить выделение как чувствительные данные"
                    style={{
                        left: Math.max(8, Math.min(manualMenu.x, window.innerWidth - 250)),
                        top: Math.max(8, Math.min(manualMenu.y, window.innerHeight - 410)),
                    }}
                >
                    <strong>Добавить «{manualMenu.text}» как…</strong>
                    {LABEL_CATALOGUE.map((label) => (
                        <button
                            key={label.id}
                            role="menuitem"
                            type="button"
                            onClick={async () => {
                                const selection = manualMenu;
                                setManualMenu(null);
                                await onManualAdd(selection, label.id);
                            }}
                        >
                            {label.title}
                        </button>
                    ))}
                    <button type="button" onClick={() => setManualMenu(null)}>
                        Отмена
                    </button>
                </div>
            ) : null}
        </main>
    );
}
