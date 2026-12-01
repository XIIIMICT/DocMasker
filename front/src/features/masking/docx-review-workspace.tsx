"use client";

import {
    Button,
    Card,
    Checkbox,
    Chip,
    Description,
    Input,
    Label,
    ListBox,
    Menu,
    Popover,
    Select,
    Tabs,
} from "@heroui/react";
import { useEffect, useMemo, useState } from "react";

import {
    expandWordLeft,
    expandWordRight,
    shrinkWordLeft,
    shrinkWordRight,
} from "@/features/masking/corrections";
import type { DocxReviewProposal, DocxReviewState } from "@/features/masking/types";
import {
    searchReviewText,
    type ReviewCandidate,
    type ReviewTextSelection,
} from "@/shared/api/docx-review";
import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { placeholdersFromKeys } from "@/shared/api/mask";
import {
    DocxViewer,
    type DocxReviewHighlight,
    type DocxReviewNavigationTarget,
} from "@/shared/ui/docx-viewer";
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

function proposalColor(label: string): "accent" | "danger" | "success" | "warning" {
    switch (label) {
        case "person":
            return "warning";
        case "email":
            return "danger";
        case "amount":
            return "success";
        default:
            return "accent";
    }
}

export function DocxReviewWorkspace({
    file,
    resultFile,
    resultKeys,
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
    onLabelChange,
    onMerge,
    onAcceptVisible,
    onManualAdd,
    onSearchAdd,
    onCancel,
}: {
    file: File;
    resultFile: Blob | null;
    resultKeys: string;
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
    onLabelChange: (id: string, label: string) => boolean;
    onMerge: (id: string, otherId: string) => void;
    onAcceptVisible: () => void;
    onManualAdd: (selection: ReviewTextSelection, label: string) => Promise<void>;
    onSearchAdd: (
        candidates: ReviewCandidate[],
        label: string,
    ) => Promise<{ added: number; conflicts: number }>;
    onCancel: () => void;
}) {
    const [previewMode, setPreviewMode] = useState<"source" | "result">("source");
    const [stepOverride, setStepOverride] = useState<1 | 2 | 3 | null>(null);
    const [manualMenu, setManualMenu] = useState<ReviewTextSelection | null>(null);
    const [acceptedExpanded, setAcceptedExpanded] = useState(false);
    const [typeChange, setTypeChange] = useState<{ id: string; label: string } | null>(null);
    const [searchText, setSearchText] = useState("");
    const [searchExpanded, setSearchExpanded] = useState(false);
    const [searchLabel, setSearchLabel] = useState("person");
    const [searchCandidates, setSearchCandidates] = useState<ReviewCandidate[]>([]);
    const [searchResultLabel, setSearchResultLabel] = useState("");
    const [searchBusy, setSearchBusy] = useState(false);
    const [searchMessage, setSearchMessage] = useState("");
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
    const activeStep: 1 | 2 | 3 = !review.loaded ? 1 : (stepOverride ?? (pending === 0 ? 3 : 2));
    const selectedIndex = selected ? proposals.findIndex((item) => item.id === selected.id) : -1;
    // Step 3 always presents the final artifact and its preview-only highlights.
    const showingResult = previewMode === "result" || activeStep === 3;
    function goToStep(step: 1 | 2 | 3) {
        if (step === 3 && pending > 0) return;
        setStepOverride(step);
        setPreviewMode(step === 1 ? "source" : resultFile ? "result" : "source");
    }

    function decide(id: string, decision: "accepted" | "rejected") {
        const target = proposals.find((item) => item.id === id);
        const matchingPending = target
            ? proposals.filter(
                  (item) =>
                      item.label === target.label &&
                      item.text === target.text &&
                      item.decision === "pending",
              ).length
            : 0;
        onDecision(id, decision);
        if (matchingPending >= pending) {
            setStepOverride(null);
            setPreviewMode("result");
        }
    }

    function acceptVisible() {
        const visiblePending = filtered.filter((item) => item.decision === "pending").length;
        onAcceptVisible();
        if (visiblePending >= pending) {
            setStepOverride(null);
            setPreviewMode("result");
        }
    }
    useEffect(() => {
        if (resultFile) setPreviewMode("result");
    }, [resultFile]);
    useEffect(() => {
        if (showingResult && !resultFile && !busy && !error && review.loaded) onPrepare();
    }, [busy, error, onPrepare, resultFile, review.loaded, showingResult]);
    useEffect(() => {
        if (review.loaded && pending === 0 && !resultFile && !busy && !error) onPrepare();
    }, [busy, error, onPrepare, pending, resultFile, review.loaded]);
    // Preview-only: highlights the generated placeholders so the reviewer sees
    // exactly what masking produced. Never written into the downloaded DOCX.
    const resultPlaceholders = useMemo(() => placeholdersFromKeys(resultKeys), [resultKeys]);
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
                selected:
                    searchCandidates.length === 0
                        ? item.id === review.selectedId
                        : searchCandidates[0]?.part === item.part &&
                          searchCandidates[0]?.container_index === item.container_index &&
                          searchCandidates[0].start < item.end &&
                          item.start < searchCandidates[0].end,
            })),
        [proposals, review.selectedId, searchCandidates.length],
    );
    const searchHighlights = useMemo<DocxReviewHighlight[]>(
        () =>
            searchCandidates
                .filter(
                    (candidate) =>
                        !proposals.some(
                            (item) =>
                                item.part === candidate.part &&
                                item.container_index === candidate.container_index &&
                                candidate.start < item.end &&
                                item.start < candidate.end,
                        ),
                )
                .map((item, index) => ({
                    id: `search:${item.id}`,
                    part: item.part,
                    paragraphIndex: item.paragraph_index,
                    containerText: item.container_text,
                    start: item.start,
                    end: item.end,
                    decision: "pending",
                    selected: index === 0,
                })),
        [proposals, searchCandidates],
    );
    const visibleHighlights = useMemo(
        () => [...highlights, ...searchHighlights],
        [highlights, searchHighlights],
    );
    const navigationTarget = useMemo<DocxReviewNavigationTarget | null>(
        () =>
            showingResult && selected
                ? {
                      part: selected.part,
                      paragraphIndex: selected.paragraph_index,
                      containerText: selected.container_text,
                      start: selected.start,
                      end: selected.end,
                  }
                : null,
        [selected, showingResult],
    );

    function adjust(item: DocxReviewProposal, range: { start: number; end: number }) {
        onRange(item.id, range.start, range.end);
    }

    function selectProposal(id: string) {
        if (!proposals.some((item) => item.id === id)) return;
        if (proposals.some((item) => item.id === id && item.decision === "accepted")) {
            setAcceptedExpanded(true);
        }
        onSelect(id);
    }

    async function runDocumentSearch() {
        const query = searchText.trim();
        if (!query || searchBusy) return;
        setSearchBusy(true);
        setSearchMessage("");
        setSearchCandidates([]);
        try {
            const matches = await searchReviewText(file, query, searchLabel);
            setSearchCandidates(matches);
            setSearchResultLabel(searchLabel);
            setPreviewMode("source");
            setSearchMessage(
                matches.length
                    ? `Найдено: ${matches.length}. Совпадения подсвечены в оригинале без учёта регистра.`
                    : "Совпадений не найдено.",
            );
            setSearchExpanded(false);
        } catch (searchError) {
            setSearchMessage(
                searchError instanceof Error ? searchError.message : "Не удалось выполнить поиск.",
            );
        } finally {
            setSearchBusy(false);
        }
    }

    async function maskSearchMatches() {
        if (!searchCandidates.length || searchResultLabel !== searchLabel) return;
        setSearchBusy(true);
        try {
            const result = await onSearchAdd(searchCandidates, searchResultLabel);
            setSearchCandidates([]);
            setSearchMessage(
                result.conflicts
                    ? `Добавлено и принято: ${result.added}. ${result.conflicts} совпадений пересекаются с другими предложениями — проверьте их границы вручную.`
                    : `Добавлено и принято совпадений: ${result.added}. Предпросмотр итогового DOCX обновлён.`,
            );
            setSearchExpanded(false);
        } catch (searchError) {
            setSearchMessage(
                searchError instanceof Error
                    ? searchError.message
                    : "Не удалось применить совпадения.",
            );
        } finally {
            setSearchBusy(false);
        }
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
                <Card className="docx-review__document-card" variant="default">
                    <header className="docx-review__document-toolbar">
                        <Tabs
                            className="docx-review__preview-tabs"
                            selectedKey={showingResult ? "result" : "source"}
                            onSelectionChange={(key) => {
                                if (activeStep === 3) return;
                                const nextMode = key as "source" | "result";
                                setPreviewMode(nextMode);
                                if (nextMode === "result" && !resultFile && !busy) onPrepare();
                            }}
                        >
                            <Tabs.ListContainer>
                                <Tabs.List aria-label="Вариант предпросмотра">
                                    <Tabs.Tab id="source">
                                        <Tabs.Indicator />
                                        Оригинал с пометками
                                    </Tabs.Tab>
                                    <Tabs.Tab id="result">
                                        <Tabs.Indicator />
                                        Итоговый DOCX
                                    </Tabs.Tab>
                                </Tabs.List>
                            </Tabs.ListContainer>
                        </Tabs>
                        <Button size="sm" variant="ghost" onPress={onCancel}>
                            Выбрать другой файл
                        </Button>
                    </header>
                    {showingResult && !resultFile ? (
                        <div className="docx-review__preview-pending" role="status">
                            <strong>
                                {busy
                                    ? "Формируем актуальный предпросмотр…"
                                    : "Подготавливаем актуальный предпросмотр после изменения решений…"}
                            </strong>
                        </div>
                    ) : (
                        <DocxViewer
                            blob={showingResult && resultFile ? resultFile : file}
                            surfaceRef={surfaceRef}
                            highlight={showingResult ? resultPlaceholders : []}
                            reviewHighlights={
                                !showingResult && review.loaded ? visibleHighlights : []
                            }
                            navigationTarget={navigationTarget}
                            onReviewSelect={selectProposal}
                            onManualSelection={!showingResult ? setManualMenu : undefined}
                        />
                    )}
                    <Card.Footer className="docx-review__document-footer">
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
                                        selectProposal(
                                            proposals[selectedIndex - 1]?.id ?? selected.id,
                                        )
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
                                        selectProposal(
                                            proposals[selectedIndex + 1]?.id ?? selected.id,
                                        )
                                    }
                                >
                                    ›
                                </Button>
                                <span
                                    className="docx-review__footer-separator"
                                    aria-hidden="true"
                                />
                                <span className="docx-review__footer-hint">
                                    Изменить фрагмент: выберите предложение справа и уточните
                                    границы.
                                </span>
                            </>
                        ) : (
                            <span>Предложения появятся здесь после проверки документа.</span>
                        )}
                    </Card.Footer>
                </Card>
            </section>

            <aside className="docx-review__sidebar">
                <Card className="docx-review__sidebar-card" variant="default">
                    {!review.loaded ? (
                        <Card.Content className="docx-review__start">
                            <Chip
                                className="docx-review__step"
                                size="sm"
                                variant="soft"
                                color="accent"
                            >
                                ШАГ 1 · ПРОВЕРКА
                            </Chip>
                            <h1>Проверка обезличивания</h1>
                            <p>
                                Просмотрите каждое найденное место в документе и решите, что
                                маскировать. Итоговый DOCX создастся только после проверки всех
                                предложений.
                            </p>
                            <Checkbox
                                className="docx-review__amount-option"
                                variant="secondary"
                                isSelected={review.includeAmounts}
                                onChange={onIncludeAmounts}
                            >
                                <Checkbox.Content>
                                    <Checkbox.Control className="docx-review__amount-control">
                                        <Checkbox.Indicator />
                                    </Checkbox.Control>
                                    <Label>Суммы</Label>
                                </Checkbox.Content>
                                <Description>
                                    Отдельная категория, включается только по вашему выбору.
                                </Description>
                            </Checkbox>
                            {error ? (
                                <Card
                                    variant="secondary"
                                    className="docx-review__error"
                                    role="alert"
                                >
                                    <Chip size="sm" variant="soft" color="danger">
                                        Ошибка
                                    </Chip>
                                    {error}
                                </Card>
                            ) : null}
                            <Button
                                variant="primary"
                                fullWidth
                                {...disabledProps(busy)}
                                onPress={onStart}
                            >
                                {busy ? "Ищем предложения…" : "Начать проверку предложений"}
                            </Button>
                        </Card.Content>
                    ) : (
                        <>
                            {activeStep === 1 ? (
                                <div className="docx-review__step-summary">
                                    <Chip
                                        className="docx-review__step"
                                        size="sm"
                                        variant="soft"
                                        color="success"
                                    >
                                        ШАГ 1 · ПРОВЕРКА ЗАВЕРШЕНА
                                    </Chip>
                                    <h1>Документ проверен</h1>
                                    <p>
                                        Найдено предложений: {proposals.length}. Настройка сумм:{" "}
                                        {review.includeAmounts ? "включена" : "выключена"}. Все
                                        решения сохранены.
                                    </p>
                                </div>
                            ) : null}
                            {activeStep === 2 ? (
                                <>
                                    <section
                                        className={`docx-review__phase${pending === 0 ? " docx-review__phase--complete" : ""}`}
                                        aria-live="polite"
                                    >
                                        <Chip
                                            className="docx-review__step"
                                            size="sm"
                                            variant="soft"
                                            color={pending === 0 ? "success" : "accent"}
                                        >
                                            <strong>
                                                ШАГ 2 · Проверка найденных чувствительных данных
                                            </strong>
                                        </Chip>
                                        <div>
                                            <p>
                                                Просмотрите предложения и решите, какие фрагменты
                                                обезличить.
                                            </p>
                                        </div>
                                    </section>
                                    <div className="docx-review__list-head">
                                        <div>
                                            <h1>Найдено: {proposals.length}</h1>
                                            <span>
                                                {pending
                                                    ? `Осталось решить: ${pending}`
                                                    : "Все решения готовы"}
                                            </span>
                                        </div>
                                        <Select
                                            className="docx-review__filter"
                                            aria-label="Фильтр по типу"
                                            selectedKey={review.filter}
                                            onSelectionChange={(key) => onFilter(String(key))}
                                        >
                                            <Select.Trigger>
                                                <Select.Value />
                                                <Select.Indicator />
                                            </Select.Trigger>
                                            <Select.Popover>
                                                <ListBox>
                                                    <ListBox.Item id="all" textValue="Все типы">
                                                        <Label>Все типы</Label>
                                                        <ListBox.ItemIndicator />
                                                    </ListBox.Item>
                                                    {LABEL_CATALOGUE.map((label) => (
                                                        <ListBox.Item
                                                            id={label.id}
                                                            key={label.id}
                                                            textValue={label.title}
                                                        >
                                                            <Label>{label.title}</Label>
                                                            <ListBox.ItemIndicator />
                                                        </ListBox.Item>
                                                    ))}
                                                </ListBox>
                                            </Select.Popover>
                                        </Select>
                                    </div>
                                    <Button
                                        className="docx-review__search-toggle"
                                        variant="secondary"
                                        aria-expanded={searchExpanded}
                                        aria-controls="docx-document-search"
                                        onPress={() => setSearchExpanded((expanded) => !expanded)}
                                    >
                                        <svg
                                            aria-hidden="true"
                                            viewBox="0 0 24 24"
                                            width="18"
                                            height="18"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                        >
                                            <circle cx="11" cy="11" r="7" />
                                            <path d="m20 20-4-4" />
                                        </svg>
                                        <span>Поиск по документу</span>
                                        {searchCandidates.length ? (
                                            <span className="docx-review__search-count">
                                                {searchCandidates.length}
                                            </span>
                                        ) : null}
                                    </Button>
                                    {searchExpanded ? (
                                        <section
                                            id="docx-document-search"
                                            className="docx-review__search"
                                            aria-label="Поиск по документу"
                                        >
                                            <div>
                                                <strong>Искать по документу</strong>
                                                <small>
                                                    Найдёт все совпадения без учёта регистра.
                                                </small>
                                            </div>
                                            <Input
                                                aria-label="Искать текст по документу"
                                                placeholder="Например, Каштанов"
                                                value={searchText}
                                                onChange={(event) => {
                                                    setSearchText(event.target.value);
                                                    setSearchCandidates([]);
                                                    setSearchMessage("");
                                                }}
                                                onKeyDown={(event) => {
                                                    if (event.key === "Enter")
                                                        void runDocumentSearch();
                                                }}
                                            />
                                            <div className="docx-review__search-controls">
                                                <Select
                                                    aria-label="Тип найденных совпадений"
                                                    selectedKey={searchLabel}
                                                    onSelectionChange={(key) => {
                                                        setSearchLabel(String(key));
                                                        setSearchCandidates([]);
                                                        setSearchMessage("");
                                                    }}
                                                >
                                                    <Select.Trigger>
                                                        <Select.Value />
                                                        <Select.Indicator />
                                                    </Select.Trigger>
                                                    <Select.Popover>
                                                        <ListBox>
                                                            {LABEL_CATALOGUE.map((label) => (
                                                                <ListBox.Item
                                                                    id={label.id}
                                                                    key={label.id}
                                                                    textValue={label.title}
                                                                >
                                                                    <Label>{label.title}</Label>
                                                                    <ListBox.ItemIndicator />
                                                                </ListBox.Item>
                                                            ))}
                                                        </ListBox>
                                                    </Select.Popover>
                                                </Select>
                                                <Button
                                                    variant="secondary"
                                                    {...disabledProps(
                                                        !searchText.trim() || searchBusy || busy,
                                                    )}
                                                    onPress={() => void runDocumentSearch()}
                                                >
                                                    {searchBusy ? "Ищем…" : "Найти"}
                                                </Button>
                                            </div>
                                            {searchMessage ? (
                                                <p
                                                    className="docx-review__search-message"
                                                    role="status"
                                                >
                                                    {searchMessage}
                                                </p>
                                            ) : null}
                                            {searchCandidates.length ? (
                                                <Button
                                                    variant="primary"
                                                    fullWidth
                                                    {...disabledProps(
                                                        searchBusy ||
                                                            busy ||
                                                            searchResultLabel !== searchLabel,
                                                    )}
                                                    onPress={() => void maskSearchMatches()}
                                                >
                                                    Маскировать все совпадения (
                                                    {searchCandidates.length})
                                                </Button>
                                            ) : null}
                                        </section>
                                    ) : searchMessage ? (
                                        <div className="docx-review__search-summary">
                                            <p
                                                className="docx-review__search-message"
                                                role="status"
                                            >
                                                {searchMessage}
                                            </p>
                                            {searchCandidates.length ? (
                                                <Button
                                                    variant="primary"
                                                    fullWidth
                                                    {...disabledProps(
                                                        searchBusy ||
                                                            busy ||
                                                            searchResultLabel !== searchLabel,
                                                    )}
                                                    onPress={() => void maskSearchMatches()}
                                                >
                                                    Маскировать все совпадения (
                                                    {searchCandidates.length})
                                                </Button>
                                            ) : null}
                                        </div>
                                    ) : null}
                                    {error ? (
                                        <Card
                                            variant="secondary"
                                            className="docx-review__error"
                                            role="alert"
                                        >
                                            <Chip size="sm" variant="soft" color="danger">
                                                Ошибка
                                            </Chip>
                                            {error}
                                        </Card>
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
                                                <Button
                                                    type="button"
                                                    variant="secondary"
                                                    className="review-accepted-stack__toggle"
                                                    aria-expanded={acceptedExpanded}
                                                    onPress={() =>
                                                        setAcceptedExpanded((expanded) => !expanded)
                                                    }
                                                >
                                                    <Chip size="sm" variant="soft" color="success">
                                                        ✓ {accepted.length}
                                                    </Chip>
                                                    <span className="review-accepted-stack__copy">
                                                        <strong>Принятые предложения</strong>
                                                        <small>
                                                            {acceptedExpanded
                                                                ? "Свернуть список"
                                                                : "Показать список"}
                                                        </small>
                                                    </span>
                                                    <span
                                                        className="review-accepted-stack__chevron"
                                                        aria-hidden="true"
                                                    >
                                                        {acceptedExpanded ? "⌃" : "⌄"}
                                                    </span>
                                                </Button>
                                            </div>
                                        ) : null}
                                        {displayed.map((item) => {
                                            const title =
                                                LABEL_CATALOGUE.find(
                                                    (label) => label.id === item.label,
                                                )?.title ?? item.label;
                                            const adjacent = mergeCandidate(item);
                                            const range = { start: item.start, end: item.end };
                                            const matchingCount = proposals.filter(
                                                (proposal) =>
                                                    proposal.label === item.label &&
                                                    proposal.text === item.text,
                                            ).length;
                                            const typeDraft =
                                                typeChange?.id === item.id
                                                    ? typeChange.label
                                                    : item.label;
                                            const isActive =
                                                item.id === review.selectedId ||
                                                item.id === featuredPending?.id;
                                            return (
                                                <div
                                                    className="review-card__hitarea"
                                                    key={item.id}
                                                    role="listitem"
                                                    onClick={(event) => {
                                                        const target = event.target;
                                                        if (
                                                            target instanceof Element &&
                                                            target.closest(
                                                                "button, input, [role='combobox'], [role='option']",
                                                            )
                                                        ) {
                                                            return;
                                                        }
                                                        selectProposal(item.id);
                                                    }}
                                                >
                                                    <Card
                                                        className={`review-card review-card--${item.label} review-card--${item.decision}${isActive ? " is-selected" : ""}`}
                                                        variant={isActive ? "secondary" : "default"}
                                                    >
                                                        <Card.Content className="review-card__content">
                                                            <Button
                                                                className="review-card__select"
                                                                variant="ghost"
                                                                onPress={() =>
                                                                    selectProposal(item.id)
                                                                }
                                                            >
                                                                <Chip
                                                                    className="review-card__number"
                                                                    size="sm"
                                                                    variant="soft"
                                                                    color={proposalColor(
                                                                        item.label,
                                                                    )}
                                                                >
                                                                    {proposals.indexOf(item) + 1}
                                                                </Chip>
                                                                <span className="review-card__body">
                                                                    <strong>{item.text}</strong>
                                                                    <span className="review-card__meta">
                                                                        <Chip
                                                                            size="sm"
                                                                            variant="primary"
                                                                            color={proposalColor(
                                                                                item.label,
                                                                            )}
                                                                        >
                                                                            {title}
                                                                        </Chip>
                                                                        <Chip
                                                                            className="review-card__status"
                                                                            size="sm"
                                                                            variant="soft"
                                                                            color={
                                                                                item.decision ===
                                                                                "accepted"
                                                                                    ? "success"
                                                                                    : item.decision ===
                                                                                        "rejected"
                                                                                      ? "danger"
                                                                                      : "warning"
                                                                            }
                                                                        >
                                                                            {item.decision ===
                                                                            "accepted"
                                                                                ? "✓ Принято"
                                                                                : item.decision ===
                                                                                    "rejected"
                                                                                  ? "× Отклонено"
                                                                                  : "● На проверке"}
                                                                        </Chip>
                                                                        {item.label ===
                                                                            "bank_details" &&
                                                                        item.detail_kind ? (
                                                                            <Chip
                                                                                size="sm"
                                                                                variant="soft"
                                                                                color="accent"
                                                                            >
                                                                                {item.detail_kind}
                                                                            </Chip>
                                                                        ) : null}
                                                                        {item.label === "snils" &&
                                                                        item.checksum_valid !==
                                                                            null &&
                                                                        item.checksum_valid !==
                                                                            undefined ? (
                                                                            <Chip
                                                                                size="sm"
                                                                                variant="soft"
                                                                                color={
                                                                                    item.checksum_valid
                                                                                        ? "success"
                                                                                        : "danger"
                                                                                }
                                                                            >
                                                                                {item.checksum_valid
                                                                                    ? "Контрольное число верно"
                                                                                    : "Контрольное число не прошло"}
                                                                            </Chip>
                                                                        ) : null}
                                                                        {item.label ===
                                                                            "passport_ru" &&
                                                                        item.context_found !==
                                                                            null &&
                                                                        item.context_found !==
                                                                            undefined ? (
                                                                            <Chip
                                                                                size="sm"
                                                                                variant="soft"
                                                                                color={
                                                                                    item.context_found
                                                                                        ? "success"
                                                                                        : "warning"
                                                                                }
                                                                            >
                                                                                {item.context_found
                                                                                    ? "Контекст паспорта найден"
                                                                                    : "Подписи рядом нет"}
                                                                            </Chip>
                                                                        ) : null}
                                                                    </span>
                                                                </span>
                                                                <span
                                                                    className="review-card__chevron"
                                                                    aria-hidden="true"
                                                                >
                                                                    {item.id ===
                                                                        review.selectedId ||
                                                                    item.id === featuredPending?.id
                                                                        ? "⌃"
                                                                        : "⌄"}
                                                                </span>
                                                            </Button>
                                                            {item.id === review.selectedId ||
                                                            item.id === featuredPending?.id ? (
                                                                <div className="review-card__expanded">
                                                                    <p className="review-card__context">
                                                                        {proposalLocation(item)}
                                                                        {matchingCount > 1
                                                                            ? ` · Совпадающих вхождений: ${matchingCount}; решение применится ко всем.`
                                                                            : ""}
                                                                    </p>
                                                                    <div className="review-card__actions">
                                                                        <Button
                                                                            size="sm"
                                                                            className="review-card__accept"
                                                                            variant={
                                                                                item.decision ===
                                                                                "accepted"
                                                                                    ? "primary"
                                                                                    : "secondary"
                                                                            }
                                                                            onPress={() =>
                                                                                decide(
                                                                                    item.id,
                                                                                    "accepted",
                                                                                )
                                                                            }
                                                                        >
                                                                            Принять
                                                                        </Button>
                                                                        <Button
                                                                            size="sm"
                                                                            className="review-card__reject"
                                                                            variant={
                                                                                item.decision ===
                                                                                "rejected"
                                                                                    ? "danger-soft"
                                                                                    : "secondary"
                                                                            }
                                                                            onPress={() =>
                                                                                decide(
                                                                                    item.id,
                                                                                    "rejected",
                                                                                )
                                                                            }
                                                                        >
                                                                            Отклонить
                                                                        </Button>
                                                                        <Button
                                                                            size="sm"
                                                                            variant="ghost"
                                                                            aria-expanded={
                                                                                item.editing
                                                                            }
                                                                            onPress={() =>
                                                                                onEdit(item.id)
                                                                            }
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
                                                                                        onMerge(
                                                                                            item.id,
                                                                                            adjacent.id,
                                                                                        )
                                                                                    }
                                                                                >
                                                                                    Объединить с «
                                                                                    {adjacent.text}»
                                                                                </Button>
                                                                            ) : null}
                                                                            <div className="review-card__type-editor">
                                                                                <Select
                                                                                    aria-label={`Тип для фрагмента ${item.text}`}
                                                                                    selectedKey={
                                                                                        typeDraft
                                                                                    }
                                                                                    onSelectionChange={(
                                                                                        key,
                                                                                    ) =>
                                                                                        setTypeChange(
                                                                                            {
                                                                                                id: item.id,
                                                                                                label: String(
                                                                                                    key,
                                                                                                ),
                                                                                            },
                                                                                        )
                                                                                    }
                                                                                >
                                                                                    <Select.Trigger>
                                                                                        <Select.Value />
                                                                                        <Select.Indicator />
                                                                                    </Select.Trigger>
                                                                                    <Select.Popover>
                                                                                        <ListBox>
                                                                                            {LABEL_CATALOGUE.map(
                                                                                                (
                                                                                                    label,
                                                                                                ) => (
                                                                                                    <ListBox.Item
                                                                                                        id={
                                                                                                            label.id
                                                                                                        }
                                                                                                        key={
                                                                                                            label.id
                                                                                                        }
                                                                                                        textValue={
                                                                                                            label.title
                                                                                                        }
                                                                                                    >
                                                                                                        <Label>
                                                                                                            {
                                                                                                                label.title
                                                                                                            }
                                                                                                        </Label>
                                                                                                        <ListBox.ItemIndicator />
                                                                                                    </ListBox.Item>
                                                                                                ),
                                                                                            )}
                                                                                        </ListBox>
                                                                                    </Select.Popover>
                                                                                </Select>
                                                                                <Button
                                                                                    size="sm"
                                                                                    variant="primary"
                                                                                    {...disabledProps(
                                                                                        typeDraft ===
                                                                                            item.label,
                                                                                    )}
                                                                                    onPress={() => {
                                                                                        if (
                                                                                            onLabelChange(
                                                                                                item.id,
                                                                                                typeDraft,
                                                                                            )
                                                                                        ) {
                                                                                            setTypeChange(
                                                                                                null,
                                                                                            );
                                                                                        }
                                                                                    }}
                                                                                >
                                                                                    Подтвердить тип
                                                                                </Button>
                                                                                <small>
                                                                                    Проверьте
                                                                                    фрагмент «
                                                                                    {item.text}» и
                                                                                    категорию.
                                                                                    {matchingCount >
                                                                                    1
                                                                                        ? ` Изменение применится ко всем ${matchingCount} совпадениям.`
                                                                                        : " Тип изменится только после подтверждения."}
                                                                                </small>
                                                                            </div>
                                                                            <div className="review-card__range">
                                                                                Фрагмент: «
                                                                                {item.text}»
                                                                            </div>
                                                                        </div>
                                                                    ) : null}
                                                                </div>
                                                            ) : null}
                                                        </Card.Content>
                                                    </Card>
                                                </div>
                                            );
                                        })}
                                    </div>
                                    <div className="docx-review__footer-actions">
                                        <Button
                                            variant="secondary"
                                            fullWidth
                                            {...disabledProps(
                                                !filtered.some(
                                                    (item) => item.decision === "pending",
                                                ),
                                            )}
                                            onPress={acceptVisible}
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
                            ) : null}
                            {activeStep === 3 ? (
                                <div className="docx-review__step-summary docx-review__step-summary--complete">
                                    <Chip
                                        className="docx-review__step"
                                        size="sm"
                                        variant="soft"
                                        color="success"
                                    >
                                        ШАГ 3 · ИТОГОВЫЙ ДОКУМЕНТ
                                    </Chip>
                                    <h1>Результат готов</h1>
                                    <p>
                                        Принято:{" "}
                                        {
                                            proposals.filter((item) => item.decision === "accepted")
                                                .length
                                        }{" "}
                                        · отклонено:{" "}
                                        {
                                            proposals.filter((item) => item.decision === "rejected")
                                                .length
                                        }
                                        . Просмотрите итоговый DOCX слева перед сохранением.
                                    </p>
                                </div>
                            ) : null}
                            <nav
                                className="docx-review__step-navigation"
                                aria-label="Переход между шагами"
                            >
                                {activeStep === 1 ? (
                                    <>
                                        <span className="docx-review__step-count">ШАГ 1 ИЗ 3</span>
                                        <Button variant="primary" onPress={() => goToStep(2)}>
                                            К шагу 2 <span aria-hidden="true">→</span>
                                        </Button>
                                    </>
                                ) : activeStep === 2 ? (
                                    <>
                                        <Button variant="secondary" onPress={() => goToStep(1)}>
                                            <span aria-hidden="true">←</span> Шаг 1
                                        </Button>
                                        <Button
                                            variant="primary"
                                            {...disabledProps(pending > 0)}
                                            onPress={() => goToStep(3)}
                                        >
                                            Шаг 3 <span aria-hidden="true">→</span>
                                        </Button>
                                    </>
                                ) : (
                                    <>
                                        <Button variant="secondary" onPress={() => goToStep(2)}>
                                            <span aria-hidden="true">←</span> Шаг 2
                                        </Button>
                                        <span className="docx-review__step-count">ШАГ 3 ИЗ 3</span>
                                    </>
                                )}
                            </nav>
                        </>
                    )}
                </Card>
            </aside>
            {manualMenu ? (
                <Popover isOpen onOpenChange={(open) => !open && setManualMenu(null)}>
                    <Popover.Trigger
                        className="docx-review__manual-anchor"
                        aria-label="Добавить выделенный фрагмент"
                        style={{ left: manualMenu.x, top: manualMenu.y }}
                    />
                    <Popover.Content
                        className="docx-review__manual-popover"
                        placement="bottom start"
                    >
                        <Popover.Dialog>
                            <Popover.Heading>Добавить «{manualMenu.text}» как…</Popover.Heading>
                            <Menu
                                aria-label="Тип чувствительных данных"
                                onAction={async (key) => {
                                    const labelId = String(key);
                                    const selection = manualMenu;
                                    setManualMenu(null);
                                    window.getSelection()?.removeAllRanges();
                                    if (labelId !== "cancel") await onManualAdd(selection, labelId);
                                }}
                            >
                                {LABEL_CATALOGUE.map((label) => (
                                    <Menu.Item key={label.id} id={label.id}>
                                        {label.title}
                                    </Menu.Item>
                                ))}
                                <Menu.Item id="cancel">Отменить выделение</Menu.Item>
                            </Menu>
                        </Popover.Dialog>
                    </Popover.Content>
                </Popover>
            ) : null}
        </main>
    );
}
