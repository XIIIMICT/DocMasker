"use client";

import {
    Card,
    Chip,
    Dropdown,
    Input,
    Label,
    Menu,
    Popover,
    ProgressBar,
    Tabs,
} from "@heroui/react";
import { useEffect, useMemo, useRef, useState } from "react";

import { profilesEnabled, type ProfileChoice } from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import { useProfileSetup } from "@/features/masking-profiles/use-profile-setup";
import { AcceptedProposalsToggle } from "@/features/masking/accepted-proposals-toggle";
import {
    expandWordLeft,
    expandWordRight,
    shrinkWordLeft,
    shrinkWordRight,
} from "@/features/masking/corrections";
import { ExceptionRequestAction } from "@/features/masking/exception-request-action";
import { ReviewPreparationProgress } from "@/features/masking/review-preparation-progress";
import { ReviewQualitySummary } from "@/features/masking/review-quality-summary";
import { ReviewResultActions } from "@/features/masking/review-result-actions";
import type { DocxReviewProposal, DocxReviewState } from "@/features/masking/types";
import {
    searchReviewText,
    type ReviewCandidate,
    type ReviewTextSelection,
} from "@/shared/api/docx-review";
import type { JobStatus } from "@/shared/api/jobs";
import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { keyEntries, placeholdersFromKeys } from "@/shared/api/mask";
import { Button } from "@/shared/ui/button";
import { codePointSlice } from "@/shared/ui/docx-coordinates";
import {
    DocxViewer,
    type DocxReviewHighlight,
    type DocxReviewNavigationTarget,
} from "@/shared/ui/docx-viewer";
import { Download, Key, NavArrowDown, Search } from "@/shared/ui/icons";

import { AppliedTypesSummary } from "./applied-types-summary";
import { remainingMoneyCopies } from "./docx-money-review";
import { conflictingIds } from "./review-conflicts";
import { ReviewTypePicker } from "./review-type-picker";

function LabelMenu({
    label,
    value,
    onChange,
    includeAll = false,
    allowedTypes,
}: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    includeAll?: boolean;
    allowedTypes?: string[];
}) {
    const selectedKeys = useMemo(() => new Set([value]), [value]);
    const title =
        value === "all"
            ? "Все типы"
            : (LABEL_CATALOGUE.find((item) => item.id === value)?.title ?? value);

    return (
        <Dropdown>
            <Button className="max-w-full" variant="tertiary" aria-label={`${label}. ${title}`}>
                <span className="truncate">{title}</span>
                <NavArrowDown className="text-muted" aria-hidden="true" />
            </Button>
            <Dropdown.Popover>
                <Dropdown.Menu
                    aria-label={label}
                    selectedKeys={selectedKeys}
                    selectionMode="single"
                    disallowEmptySelection
                    onSelectionChange={(keys) => {
                        if (keys === "all") return;
                        const [key] = keys;
                        if (key !== undefined) onChange(String(key));
                    }}
                >
                    {includeAll ? (
                        <Dropdown.Item id="all" textValue="Все типы">
                            <Dropdown.ItemIndicator />
                            Все типы
                        </Dropdown.Item>
                    ) : null}
                    {LABEL_CATALOGUE.filter(
                        (item) => !allowedTypes || allowedTypes.includes(item.id),
                    ).map((item) => (
                        <Dropdown.Item id={item.id} key={item.id} textValue={item.title}>
                            <Dropdown.ItemIndicator />
                            {item.title}
                        </Dropdown.Item>
                    ))}
                </Dropdown.Menu>
            </Dropdown.Popover>
        </Dropdown>
    );
}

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
    initialProfile,
    onProfileDraft,
    resultFile,
    resultKeys,
    appliedCounts,
    onPrepare,
    review,
    busy,
    error,
    surfaceRef,
    onTypesChange,
    onStart,
    onSelect,
    onEdit,
    onFilter,
    onDecision,
    onRange,
    onLabelChange,
    onMerge,
    onAcceptVisible,
    onDownloadDocument,
    onDownloadKeys,
    onDownloadArchive,
    onPrint,
    onEmail,
    onManualAdd,
    sessionId,
    onSearchAdd,
    onChooseAnotherFile,
}: {
    file: File;
    initialProfile?: ProfileChoice;
    onProfileDraft?: (choice: ProfileChoice) => void;
    resultFile: Blob | null;
    resultKeys: string;
    appliedCounts?: Record<string, number>;
    onPrepare: () => void;
    review: DocxReviewState;
    busy: boolean;
    error: string | null;
    surfaceRef: React.RefObject<HTMLDivElement | null>;
    onTypesChange: (labels: string[]) => void;
    onStart: (onProgress: (status: JobStatus) => void, profile?: ProfileChoice) => void;
    onSelect: (id: string) => void;
    onEdit: (id: string) => void;
    onFilter: (filter: string) => void;
    onDecision: (id: string, decision: "accepted" | "rejected", nextId?: string) => void;
    onRange: (id: string, start: number, end: number) => void;
    onLabelChange: (id: string, label: string) => boolean;
    onMerge: (id: string, otherId: string) => void;
    onAcceptVisible: () => void;
    onDownloadDocument: () => void;
    onDownloadKeys: () => void;
    onDownloadArchive: (encryptZip?: boolean) => void;
    onPrint: () => void;
    onEmail: () => void;
    onManualAdd: (selection: ReviewTextSelection, label: string) => Promise<void>;
    sessionId: string | null;
    onSearchAdd: (
        candidates: ReviewCandidate[],
        label: string,
    ) => Promise<{ added: number; conflicts: number }>;
    onChooseAnotherFile: () => void;
}) {
    const profiles = useProfileSetup(
        review.profileDraft ?? initialProfile ?? review.profileChoice,
        review.loaded || Boolean(initialProfile),
        review.profileChoice ?? initialProfile,
    );
    const importedAnalysis = useRef<File | null>(null);
    useEffect(() => {
        if (!initialProfile || review.loaded || busy || importedAnalysis.current === file) return;
        // Defer until the imported source has committed; StrictMode cleanup cancels
        // the first scheduled run rather than aborting a started analysis.
        const timer = window.setTimeout(() => {
            importedAnalysis.current = file;
            profiles.apply(initialProfile);
            onStart(setJobProgress, initialProfile);
        }, 0);
        return () => window.clearTimeout(timer);
    }, [file, initialProfile, review.loaded, busy, onStart]);
    const [previewMode, setPreviewMode] = useState<"source" | "result" | "keys">("source");
    const [renderedPreview, setRenderedPreview] = useState<{
        blob: Blob;
        ready: boolean;
        failed?: boolean;
    } | null>(null);
    const [stepOverride, setStepOverride] = useState<1 | 2 | 3 | null>(null);
    const [manualMenu, setManualMenu] = useState<ReviewTextSelection | null>(null);
    // Hover previews do not reorder the review list or change review decisions.
    const [hoverPreview, setHoverPreview] = useState<{ id: string } | null>(null);
    const hoveredCardVisit = useRef<string | null>(null);
    const [acceptedExpanded, setAcceptedExpanded] = useState(false);
    const [typeChange, setTypeChange] = useState<{ id: string; label: string } | null>(null);
    const [searchText, setSearchText] = useState("");
    const [searchExpanded, setSearchExpanded] = useState(false);
    const [searchLabel, setSearchLabel] = useState("person");
    useEffect(() => {
        if (review.selectedTypes && !review.selectedTypes.includes(searchLabel))
            setSearchLabel(review.selectedTypes[0] ?? "");
    }, [review.selectedTypes, searchLabel]);
    const [searchCandidates, setSearchCandidates] = useState<ReviewCandidate[]>([]);
    const [searchResultLabel, setSearchResultLabel] = useState("");
    const [searchBusy, setSearchBusy] = useState(false);
    const [jobProgress, setJobProgress] = useState<JobStatus | null>(null);
    const [searchMessage, setSearchMessage] = useState("");
    const [stepJump, setStepJump] = useState<{ from: number; to: number; id: number } | null>(null);
    const previousStep = useRef(1);
    const explicitPreviewChoice = useRef(false);
    const proposals = review.proposals;
    const conflicts = useMemo(() => conflictingIds(proposals), [proposals]);
    const remainingCopies = useMemo(() => remainingMoneyCopies(proposals), [proposals]);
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
    const showingKeys = previewMode === "keys";
    const showingResult = previewMode === "result";
    const displayedBlob = showingResult ? resultFile : file;
    const previewReady = showingKeys
        ? Boolean(resultKeys.trim())
        : renderedPreview?.blob === displayedBlob && renderedPreview?.ready === true;
    const reviewBusy = busy || !previewReady;
    const previewFailed =
        Boolean(error) ||
        (!showingKeys && renderedPreview?.blob === displayedBlob && renderedPreview?.failed);
    const previewingCard =
        activeStep === 2 && !showingResult && !showingKeys && hoverPreview !== null;
    const sourceSelected =
        (previewingCard ? proposals.find((item) => item.id === hoverPreview.id) : null) ?? selected;
    useEffect(() => {
        hoveredCardVisit.current = null;
        setHoverPreview(null);
    }, [review.selectedId, activeStep]);

    useEffect(() => {
        const from = previousStep.current;
        const to = activeStep;
        previousStep.current = to;
        if (from === to) return;
        const id = Date.now();
        setStepJump({ from, to, id });
        const timeout = window.setTimeout(() => setStepJump(null), 4700);
        return () => window.clearTimeout(timeout);
    }, [activeStep]);
    function goToStep(step: 1 | 2 | 3) {
        if (step === 3 && pending > 0) return;
        setStepOverride(step);
        explicitPreviewChoice.current = true;
        setPreviewMode(step !== 3 ? "source" : resultFile ? "result" : "source");
    }

    function decide(id: string, decision: "accepted" | "rejected") {
        if (reviewBusy) return;
        const target = proposals.find((item) => item.id === id);
        if (!target) return;
        const remainingPending = proposals.filter(
            (item) =>
                item.decision === "pending" &&
                !(target.label === "amount"
                    ? item.id === target.id
                    : item.label === target.label && item.text === target.text),
        );
        onDecision(id, decision, remainingPending[0]?.id);
        if (remainingPending.length === 0) {
            setStepOverride(null);
            explicitPreviewChoice.current = true;
            setPreviewMode("result");
            setAcceptedExpanded(false);
            return;
        }

        // A decision applies to every proposal with the same entity and value.
        // Keep the accepted stack visible and advance the original-document
        // selection so its marker is centered and highlighted immediately.
        explicitPreviewChoice.current = true;
        setStepOverride(2);
        setPreviewMode("source");
        setAcceptedExpanded(false);
    }

    function acceptVisible() {
        if (reviewBusy || conflicts.size) return;
        const visiblePending = filtered.filter((item) => item.decision === "pending").length;
        onAcceptVisible();
        if (visiblePending >= pending) {
            setStepOverride(null);
            setPreviewMode("result");
        }
    }
    useEffect(() => {
        if (resultFile && !explicitPreviewChoice.current) setPreviewMode("result");
    }, [resultFile]);
    useEffect(() => {
        if (
            (showingResult || showingKeys || pending === 0) &&
            !resultFile &&
            !busy &&
            !error &&
            review.loaded
        )
            onPrepare();
    }, [busy, error, onPrepare, pending, resultFile, review.loaded, showingResult, showingKeys]);
    // Preview-only: highlights the generated placeholders so the reviewer sees
    // exactly what masking produced. Never written into the downloaded DOCX.
    const resultPlaceholders = useMemo(() => placeholdersFromKeys(resultKeys), [resultKeys]);
    const activeResultPlaceholder = useMemo(() => {
        if (!selected) return null;
        const prefix = `[${selected.label.toUpperCase()}_`;
        const activeValue = selected.mask_ranges?.[0]
            ? codePointSlice(
                  selected.container_text,
                  selected.mask_ranges[0].start,
                  selected.mask_ranges[0].end,
              )
            : selected.text;
        return (
            keyEntries(resultKeys).find(
                ([placeholder, value]) => placeholder.startsWith(prefix) && value === activeValue,
            )?.[0] ?? null
        );
    }, [resultKeys, selected]);
    const highlights = useMemo<DocxReviewHighlight[]>(
        () =>
            proposals.flatMap((item) =>
                (item.label === "amount" && item.mask_ranges?.length
                    ? item.mask_ranges
                    : [{ start: item.start, end: item.end }]
                ).map((range) => ({
                    id: item.id,
                    text: codePointSlice(item.container_text, range.start, range.end),
                    part: item.part,
                    paragraphIndex: item.paragraph_index,
                    containerText: item.container_text,
                    start: range.start,
                    end: range.end,
                    decision: item.decision,
                    dictionaryMatch: item.dictionary_match,
                    selected:
                        previewingCard || searchCandidates.length === 0
                            ? item.id === sourceSelected?.id
                            : searchCandidates[0]?.part === item.part &&
                              searchCandidates[0]?.container_index === item.container_index &&
                              searchCandidates[0].start < item.end &&
                              item.start < searchCandidates[0].end,
                })),
            ),
        [proposals, sourceSelected?.id, hoverPreview, previewingCard, searchCandidates.length],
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
                    selected: index === 0 && !previewingCard,
                })),
        [proposals, searchCandidates, previewingCard],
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
        // Range edits are unresolved until the operator explicitly accepts them.
        // Return to the source pane so provisional masking cannot look accepted.
        explicitPreviewChoice.current = true;
        setPreviewMode("source");
        setAcceptedExpanded(false);
        onRange(item.id, range.start, range.end);
    }

    function previewProposal(id: string) {
        if (activeStep !== 2 || busy || showingResult || showingKeys) return;
        if (hoveredCardVisit.current === id) return;
        hoveredCardVisit.current = id;
        // Only physical movement/focus starts a visit: reordered cards must not
        // steal navigation from an explicit click under a stationary pointer.
        // A new visit also re-centers after manual document scrolling.
        setHoverPreview({ id });
    }

    function selectProposal(id: string) {
        if (!proposals.some((item) => item.id === id)) return;
        setHoverPreview(null);
        explicitPreviewChoice.current = true;
        setPreviewMode("source");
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
            const matches = await searchReviewText(
                file,
                query,
                searchLabel,
                sessionId ?? undefined,
                { selectedTypes: review.selectedTypes, analysis: review.analysis },
            );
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
                /^\s+$/.test(codePointSlice(item.container_text, item.end, other.start)),
        );
    }

    if (profiles.open)
        return (
            <ProfileScreen
                fileName={file.name}
                format="docx"
                initialChoice={profiles.draft}
                hasReview={review.loaded}
                onDraft={(choice) => {
                    profiles.setDraft(choice);
                    onProfileDraft?.(choice);
                }}
                onBack={() => profiles.setOpen(false)}
                onAnalyze={(choice) => {
                    profiles.apply(choice);
                    setStepOverride(null);
                    setPreviewMode("source");
                    setJobProgress(null);
                    onStart(setJobProgress, choice);
                }}
            />
        );

    return (
        <main className="docx-review" aria-label="Рецензирование маскировки DOCX">
            <div className="docx-review__header">
                {profilesEnabled ? (
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3">
                        <span className="text-muted text-sm">
                            {profiles.applied
                                ? `Профиль: ${profiles.applied.profile.name} · Категорий: ${profiles.applied.attributes.length}`
                                : "Профиль ещё не применён"}
                        </span>
                        <Button
                            variant="ghost"
                            size="sm"
                            isDisabled={busy}
                            onPress={() => profiles.setOpen(true)}
                        >
                            Изменить профиль
                        </Button>
                    </div>
                ) : null}
                <Card className="docx-review__step-card" variant="default">
                    <Card.Header className="docx-review__step-header">
                        <nav
                            className="docx-review__step-navigation"
                            aria-label="Переход между шагами"
                        >
                            <div className="xlsx-review__step-control docx-review__step-control">
                                <Tabs
                                    selectedKey={String(activeStep)}
                                    onSelectionChange={(key) => {
                                        if (key === "1" || key === "2" || key === "3") {
                                            goToStep(Number(key) as 1 | 2 | 3);
                                        }
                                    }}
                                >
                                    <Tabs.ListContainer className="xlsx-review__step-track">
                                        <Tabs.List aria-label="Переход между шагами DOCX">
                                            {[1, 2, 3].map((step) => (
                                                <Tabs.Tab
                                                    key={step}
                                                    id={String(step)}
                                                    className="xlsx-review__step-tab"
                                                    isDisabled={
                                                        (step > 1 && !review.loaded) ||
                                                        (step === 3 && pending > 0)
                                                    }
                                                >
                                                    Шаг {step} <Tabs.Indicator />
                                                </Tabs.Tab>
                                            ))}
                                        </Tabs.List>
                                    </Tabs.ListContainer>
                                </Tabs>
                                {stepJump ? (
                                    <span
                                        key={stepJump.id}
                                        className="xlsx-review__paw-trail"
                                        aria-hidden="true"
                                        style={{
                                            left: `${((Math.min(stepJump.from, stepJump.to) - 0.5) * 100) / 3}%`,
                                            width: `${(Math.abs(stepJump.to - stepJump.from) * 100) / 3}%`,
                                        }}
                                    >
                                        {[0, 1, 2, 3, 4].map((index) => (
                                            <svg
                                                key={index}
                                                className={`xlsx-review__paw xlsx-review__paw--${index + 1}`}
                                                viewBox="0 0 24 24"
                                                fill="currentColor"
                                            >
                                                <ellipse cx="12" cy="16" rx="5" ry="4.2" />
                                                <ellipse cx="5.5" cy="8" rx="2.4" ry="3" />
                                                <ellipse cx="10.5" cy="5.7" rx="2.3" ry="3" />
                                                <ellipse cx="15.6" cy="6.4" rx="2.3" ry="3" />
                                                <ellipse cx="19.4" cy="10" rx="2.2" ry="2.8" />
                                            </svg>
                                        ))}
                                    </span>
                                ) : null}
                                <span
                                    className={
                                        "xlsx-review__dog-position" +
                                        (stepJump && stepJump.to < stepJump.from
                                            ? " is-backward"
                                            : "")
                                    }
                                    aria-hidden="true"
                                    style={{ left: `${((activeStep - 0.5) * 100) / 3}%` }}
                                >
                                    <img key={activeStep} src="/kashtanka-jump.png" alt="" />
                                </span>
                            </div>
                        </nav>
                        {review.loaded ? (
                            <p className="text-muted min-w-0 text-sm">
                                Конфликтов: {conflicts.size} · Принято:{" "}
                                {proposals.filter((item) => item.decision === "accepted").length} ·
                                На проверке: {pending} · Отклонено:{" "}
                                {proposals.filter((item) => item.decision === "rejected").length}
                            </p>
                        ) : null}
                        {conflicts.size > 0 ? (
                            <p className="text-warning min-w-0 text-sm" role="alert">
                                Конфликт типов: фрагменты пересекаются. Отклоните одно из
                                пересекающихся предложений перед выгрузкой.
                            </p>
                        ) : null}
                        {!review.loaded ? (
                            <span className="docx-review__step-caption">
                                Проверка обезличивания
                            </span>
                        ) : null}
                        <Button
                            className="review__choose-file"
                            size="sm"
                            variant="tertiary"
                            onPress={onChooseAnotherFile}
                        >
                            Выбрать другой файл
                        </Button>
                    </Card.Header>
                </Card>
            </div>
            <section className="docx-review__document">
                <Card className="docx-review__document-card" variant="default">
                    <Card.Header className="docx-review__document-toolbar">
                        <Tabs
                            className="docx-review__preview-tabs"
                            selectedKey={previewMode}
                            onSelectionChange={(key) => {
                                const nextMode = key as "source" | "result" | "keys";
                                explicitPreviewChoice.current = true;
                                setPreviewMode(nextMode);
                                // The effect below owns result preparation; invoking
                                // it here too can submit two exports in one render.
                                // An explicit revisit after an error is a retry, not
                                // an automatic loop that repeats expensive exports.
                                if (nextMode !== "source" && !resultFile && !busy && error)
                                    onPrepare();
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
                                    <Tabs.Tab id="keys" isDisabled={!review.loaded || busy}>
                                        <Tabs.Indicator />
                                        Ключи демаскировки
                                    </Tabs.Tab>
                                </Tabs.List>
                            </Tabs.ListContainer>
                        </Tabs>
                    </Card.Header>
                    {showingKeys ? (
                        <section className="docx-review__keys-view">
                            <Card variant="secondary" className="docx-review__keys-warning">
                                <Key className="text-muted size-5 shrink-0" aria-hidden="true" />
                                <Card.Header className="min-w-0 flex-1">
                                    <Card.Title>Ключи содержат исходные значения</Card.Title>
                                    <Card.Description>
                                        {pending > 0
                                            ? "Это предварительный набор. Скачать ключи можно после завершения проверки на шаге 3."
                                            : "Храните YAML отдельно и передавайте только тем, кому нужно восстановить документ."}
                                    </Card.Description>
                                </Card.Header>
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    isDisabled={pending > 0 || busy || !resultKeys.trim()}
                                    onPress={onDownloadKeys}
                                >
                                    <Download aria-hidden="true" /> Скачать YAML
                                </Button>
                            </Card>
                            {!resultKeys.trim() ? (
                                error ? (
                                    <Card.Description>Ключи пока не подготовлены.</Card.Description>
                                ) : (
                                    <ReviewPreparationProgress label="Готовим ключи демаскировки…" />
                                )
                            ) : (
                                <pre
                                    className="docx-review__keys-content"
                                    aria-label="Ключи демаскировки YAML"
                                >
                                    {resultKeys}
                                </pre>
                            )}
                        </section>
                    ) : showingResult && !resultFile ? (
                        <Card
                            variant="secondary"
                            className="docx-review__preview-pending"
                            role="status"
                        >
                            <Card.Description>
                                {busy
                                    ? "Формируем актуальный предпросмотр…"
                                    : "Подготавливаем актуальный предпросмотр после изменения решений…"}
                            </Card.Description>
                        </Card>
                    ) : (
                        <DocxViewer
                            blob={showingResult && resultFile ? resultFile : file}
                            surfaceRef={surfaceRef}
                            highlight={showingResult ? resultPlaceholders : []}
                            highlightPlaceholders={showingResult && review.loaded}
                            activeHighlight={showingResult ? activeResultPlaceholder : null}
                            reviewHighlights={
                                !showingResult && review.loaded ? visibleHighlights : []
                            }
                            navigationTarget={navigationTarget}
                            onReviewSelect={selectProposal}
                            onReadyChange={(blob, ready, failed) =>
                                setRenderedPreview({ blob, ready, failed })
                            }
                            onManualSelection={
                                !showingResult && activeStep === 2 ? setManualMenu : undefined
                            }
                        />
                    )}
                    {review.loaded ? (
                        <Card
                            variant="secondary"
                            className="m-3 p-3"
                            aria-label="Охват проверки DOCX"
                        >
                            <Card.Content className="text-sm">
                                Проверяются доступные текстовые контейнеры DOCX. Комментарии,
                                удалённые правки и текстовые метаданные удаляются при экспорте.
                                Произвольное содержимое customXml не проверяется полностью.
                                Изображения не проверяются OCR; неподдерживаемые бинарные вложения
                                отклоняются.
                            </Card.Content>
                        </Card>
                    ) : null}
                    {remainingCopies.length ? (
                        <Card
                            variant="secondary"
                            className="m-3 p-3"
                            role="status"
                            aria-label="Возможные оставшиеся копии суммы"
                        >
                            <Card.Header>
                                <Card.Title>
                                    Возможные оставшиеся копии суммы: {remainingCopies.length}
                                </Card.Title>
                            </Card.Header>
                            <Card.Content>
                                <p className="text-sm">
                                    Совпадают значение, валюта и совместимый денежный контекст. Эти
                                    вхождения не приняты автоматически.
                                </p>
                                {remainingCopies.map((item) => (
                                    <Button
                                        key={item.id}
                                        variant="tertiary"
                                        size="sm"
                                        onPress={() => {
                                            goToStep(2);
                                            setPreviewMode("source");
                                            selectProposal(item.id);
                                        }}
                                    >
                                        {proposalLocation(item)} · {item.text}
                                    </Button>
                                ))}
                            </Card.Content>
                        </Card>
                    ) : null}
                    {proposals.some(
                        (item) =>
                            item.label === "amount" &&
                            item.manuallyCorrected &&
                            item.decision === "accepted",
                    ) ? (
                        <Card.Description className="px-3">
                            После ручного изменения суммы проверьте возможные повторы поиском:
                            автоматические денежные сведения изменённой карточки сброшены.
                        </Card.Description>
                    ) : null}
                    <Card.Footer className="docx-review__document-footer">
                        {showingKeys ? (
                            <span>Предпросмотр YAML-файла ключей демаскировки.</span>
                        ) : showingResult ? (
                            <span>Предпросмотр точного DOCX, который будет скачан.</span>
                        ) : review.loaded && selected ? (
                            <>
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    isIconOnly
                                    aria-label="Предыдущее предложение"
                                    isDisabled={selectedIndex <= 0}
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
                                    variant="tertiary"
                                    isIconOnly
                                    aria-label="Следующее предложение"
                                    isDisabled={selectedIndex >= proposals.length - 1}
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
                <Card
                    className={`docx-review__sidebar-card${activeStep === 1 ? " docx-review__sidebar-card--start" : ""}`}
                    variant="default"
                >
                    {activeStep === 1 && !profilesEnabled ? (
                        <Card.Content className="min-w-0 flex-none p-6 pb-0">
                            <ReviewTypePicker
                                format="docx"
                                value={review.selectedTypes}
                                onChange={(labels) => {
                                    setStepOverride(null);
                                    setPreviewMode("source");
                                    onTypesChange(labels);
                                }}
                            />
                        </Card.Content>
                    ) : null}
                    {!review.loaded ? (
                        <Card.Content className="docx-review__start">
                            <Chip className="docx-review__step" size="sm" variant="soft">
                                ШАГ 1 · ПРОВЕРКА
                            </Chip>
                            <Card.Title>Проверка обезличивания</Card.Title>
                            <Card.Description>
                                Просмотрите каждое найденное место в документе и решите, что
                                маскировать. Итоговый DOCX создастся только после проверки всех
                                предложений.
                            </Card.Description>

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
                            {busy ? (
                                <ProgressBar
                                    aria-label="Ход проверки документа Word"
                                    color="accent"
                                    size="sm"
                                    value={
                                        jobProgress &&
                                        ["detection", "archive", "completed"].includes(
                                            jobProgress.phase,
                                        )
                                            ? jobProgress.progress
                                            : undefined
                                    }
                                    isIndeterminate={
                                        !jobProgress ||
                                        !["detection", "archive", "completed"].includes(
                                            jobProgress.phase,
                                        )
                                    }
                                >
                                    <div className="flex items-center justify-between gap-3">
                                        <Label>
                                            {jobProgress?.phase === "detection"
                                                ? "Проверяем содержимое документа…"
                                                : jobProgress?.phase === "archive"
                                                  ? "Формируем предложения…"
                                                  : jobProgress?.phase === "completed"
                                                    ? "Загружаем результат проверки…"
                                                    : jobProgress?.status === "queued" ||
                                                        jobProgress?.status === "staging"
                                                      ? "Задание в очереди…"
                                                      : jobProgress?.phase === "validation"
                                                        ? "Подготавливаем документ Word…"
                                                        : "Подготавливаем проверку…"}
                                        </Label>
                                        {jobProgress &&
                                        ["detection", "archive", "completed"].includes(
                                            jobProgress.phase,
                                        ) ? (
                                            <ProgressBar.Output />
                                        ) : null}
                                    </div>
                                    <ProgressBar.Track>
                                        <ProgressBar.Fill />
                                    </ProgressBar.Track>
                                </ProgressBar>
                            ) : (
                                <Button
                                    variant="primary"
                                    fullWidth
                                    isDisabled={!profilesEnabled && !review.selectedTypes?.length}
                                    onPress={() => {
                                        setJobProgress(null);
                                        if (profilesEnabled) profiles.setOpen(true);
                                        else void onStart(setJobProgress);
                                    }}
                                >
                                    Начать проверку предложений
                                </Button>
                            )}
                        </Card.Content>
                    ) : (
                        <>
                            {activeStep === 1 ? (
                                <div className="docx-review__step-summary">
                                    <Chip className="docx-review__step" size="sm" variant="soft">
                                        ШАГ 1 · ПРОВЕРКА ЗАВЕРШЕНА
                                    </Chip>
                                    <Card.Title>Документ проверен</Card.Title>
                                    <Card.Description>
                                        Найдено предложений: {proposals.length}. Суммы:{" "}
                                        {review.selectedTypes?.includes("amount")
                                            ? "включена"
                                            : "выключена"}
                                        . Все решения сохранены.
                                    </Card.Description>
                                </div>
                            ) : null}
                            {activeStep === 2 ? (
                                <>
                                    <Card className="docx-review__phase" variant="secondary">
                                        <Card.Header className="gap-1">
                                            <Chip
                                                className="docx-review__step"
                                                size="sm"
                                                variant="soft"
                                            >
                                                ШАГ 2 · Проверка найденных чувствительных данных
                                            </Chip>
                                            <Card.Description>
                                                Решите, какие фрагменты обезличить.
                                            </Card.Description>
                                        </Card.Header>
                                    </Card>
                                    <div className="docx-review__list-head">
                                        <div>
                                            <Card.Title>Найдено: {proposals.length}</Card.Title>
                                            <Card.Description>
                                                {pending
                                                    ? `Осталось решить: ${pending}`
                                                    : "Все решения готовы"}
                                                {` · По словарю: ${proposals.filter((item) => item.dictionary_match).length}`}
                                            </Card.Description>
                                        </div>
                                        <LabelMenu
                                            allowedTypes={review.selectedTypes}
                                            label="Фильтр по типу"
                                            value={review.filter}
                                            onChange={onFilter}
                                            includeAll
                                        />
                                    </div>
                                    <Button
                                        className="docx-review__search-toggle"
                                        variant="tertiary"
                                        size="sm"
                                        aria-expanded={searchExpanded}
                                        aria-controls="docx-document-search"
                                        onPress={() => setSearchExpanded((expanded) => !expanded)}
                                    >
                                        <Search className="text-muted" aria-hidden="true" />
                                        <span>Поиск по документу</span>
                                        {searchCandidates.length ? (
                                            <Chip size="sm" variant="soft">
                                                {searchCandidates.length}
                                            </Chip>
                                        ) : null}
                                    </Button>
                                    {searchExpanded ? (
                                        <Card
                                            id="docx-document-search"
                                            className="docx-review__search"
                                            variant="secondary"
                                            role="region"
                                            aria-label="Поиск по документу"
                                        >
                                            <Card.Header>
                                                <Card.Title>Искать по документу</Card.Title>
                                                <Card.Description>
                                                    Найдёт все совпадения без учёта регистра.
                                                </Card.Description>
                                            </Card.Header>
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
                                                <LabelMenu
                                                    allowedTypes={review.selectedTypes}
                                                    label="Тип найденных совпадений"
                                                    value={searchLabel}
                                                    onChange={(value) => {
                                                        setSearchLabel(value);
                                                        setSearchCandidates([]);
                                                        setSearchMessage("");
                                                    }}
                                                />
                                                <Button
                                                    variant="secondary"
                                                    isDisabled={
                                                        !searchText.trim() || searchBusy || busy
                                                    }
                                                    onPress={() => void runDocumentSearch()}
                                                >
                                                    {searchBusy ? "Ищем…" : "Найти"}
                                                </Button>
                                            </div>
                                            {searchMessage ? (
                                                <Card.Description role="status">
                                                    {searchMessage}
                                                </Card.Description>
                                            ) : null}
                                            {searchCandidates.length ? (
                                                <Button
                                                    variant="primary"
                                                    fullWidth
                                                    isDisabled={
                                                        searchBusy ||
                                                        busy ||
                                                        searchResultLabel !== searchLabel
                                                    }
                                                    onPress={() => void maskSearchMatches()}
                                                >
                                                    Маскировать все совпадения (
                                                    {searchCandidates.length})
                                                </Button>
                                            ) : null}
                                        </Card>
                                    ) : null}
                                    {!searchExpanded && searchMessage ? (
                                        <div className="docx-review__search-result">
                                            <Card.Description role="status">
                                                {searchCandidates.length
                                                    ? `Найдено совпадений: ${searchCandidates.length}`
                                                    : searchMessage}
                                            </Card.Description>
                                            {searchCandidates.length ? (
                                                <Button
                                                    size="sm"
                                                    isDisabled={
                                                        searchBusy ||
                                                        busy ||
                                                        searchResultLabel !== searchLabel
                                                    }
                                                    variant="primary"
                                                    onPress={() => void maskSearchMatches()}
                                                >
                                                    Маскировать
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
                                                <AcceptedProposalsToggle
                                                    count={accepted.length}
                                                    expanded={acceptedExpanded}
                                                    onToggle={() =>
                                                        setAcceptedExpanded((expanded) => !expanded)
                                                    }
                                                />
                                            </div>
                                        ) : null}
                                        {displayed.map((item) => {
                                            const title =
                                                LABEL_CATALOGUE.find(
                                                    (label) => label.id === item.label,
                                                )?.title ?? item.label;
                                            const adjacent = mergeCandidate(item);
                                            const range = { start: item.start, end: item.end };
                                            const matchingCount =
                                                item.label === "amount"
                                                    ? 1
                                                    : proposals.filter(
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
                                                    onMouseMove={() => previewProposal(item.id)}
                                                    onMouseLeave={() => {
                                                        hoveredCardVisit.current = null;
                                                    }}
                                                    onFocusCapture={() => previewProposal(item.id)}
                                                    onClick={(event) => {
                                                        const target = event.target;
                                                        if (
                                                            target instanceof Element &&
                                                            target.closest(
                                                                "button, input, [role='menu']",
                                                            )
                                                        ) {
                                                            return;
                                                        }
                                                        selectProposal(item.id);
                                                    }}
                                                >
                                                    <Card
                                                        className={`review-card p-3 review-card--${item.label} review-card--${item.decision}${isActive ? " is-selected" : ""}`}
                                                        variant={isActive ? "secondary" : "default"}
                                                    >
                                                        <Card.Content className="review-card__content">
                                                            <Button
                                                                className="review-card__select"
                                                                variant="ghost"
                                                                aria-expanded={isActive}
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
                                                                            variant="soft"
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
                                                                        {item.dictionary_match ? (
                                                                            <Chip
                                                                                size="sm"
                                                                                variant="soft"
                                                                                color="accent"
                                                                            >
                                                                                По словарю
                                                                            </Chip>
                                                                        ) : null}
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
                                                                <NavArrowDown
                                                                    className={`review-card__chevron${isActive ? " rotate-180" : ""}`}
                                                                    aria-hidden="true"
                                                                />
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
                                                                    {item.label === "amount" ? (
                                                                        <Card
                                                                            className="review-card__money-info"
                                                                            variant="secondary"
                                                                        >
                                                                            <Card.Content>
                                                                                <div className="review-card__money-meta">
                                                                                    <Chip
                                                                                        size="sm"
                                                                                        variant="soft"
                                                                                        color={
                                                                                            item.money_status?.startsWith(
                                                                                                "явное",
                                                                                            ) ||
                                                                                            item.money_status?.includes(
                                                                                                "совпадают",
                                                                                            )
                                                                                                ? "success"
                                                                                                : "warning"
                                                                                        }
                                                                                    >
                                                                                        {item.money_status ??
                                                                                            "Денежный кандидат"}
                                                                                    </Chip>
                                                                                    {item.money_currency ? (
                                                                                        <Chip
                                                                                            size="sm"
                                                                                            variant="soft"
                                                                                            color="accent"
                                                                                        >
                                                                                            {
                                                                                                item.money_currency
                                                                                            }
                                                                                        </Chip>
                                                                                    ) : null}
                                                                                </div>
                                                                                <p>
                                                                                    Основание:{" "}
                                                                                    {item.money_reason ??
                                                                                        "денежный контекст"}
                                                                                    {item.money_role
                                                                                        ? ` · ${item.money_role}`
                                                                                        : ""}
                                                                                </p>
                                                                                {item.mask_ranges &&
                                                                                item.mask_ranges
                                                                                    .length > 1 ? (
                                                                                    <p>
                                                                                        При принятии
                                                                                        заменятся
                                                                                        числовые
                                                                                        части,
                                                                                        обозначения
                                                                                        валюты
                                                                                        сохранятся.
                                                                                    </p>
                                                                                ) : null}
                                                                                {item.money_warning ? (
                                                                                    <p className="review-card__money-warning">
                                                                                        {
                                                                                            item.money_warning
                                                                                        }
                                                                                    </p>
                                                                                ) : null}
                                                                            </Card.Content>
                                                                        </Card>
                                                                    ) : null}
                                                                    <div className="review-card__actions">
                                                                        <Button
                                                                            size="sm"
                                                                            variant="primary"
                                                                            isDisabled={reviewBusy}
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
                                                                            variant="danger-soft"
                                                                            isDisabled={reviewBusy}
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
                                                                            variant="tertiary"
                                                                            aria-expanded={
                                                                                item.editing
                                                                            }
                                                                            onPress={() =>
                                                                                onEdit(item.id)
                                                                            }
                                                                        >
                                                                            Изменить фрагмент
                                                                        </Button>
                                                                        {item.label ===
                                                                        "organization" ? (
                                                                            <ExceptionRequestAction
                                                                                value={item.text}
                                                                                label={item.label}
                                                                                labelTitle={
                                                                                    LABEL_CATALOGUE.find(
                                                                                        (entry) =>
                                                                                            entry.id ===
                                                                                            item.label,
                                                                                    )?.title ??
                                                                                    item.label
                                                                                }
                                                                            />
                                                                        ) : null}
                                                                    </div>
                                                                    {item.editing ? (
                                                                        <div className="review-card__editor">
                                                                            <div className="review-card__adjust-row">
                                                                                <Button
                                                                                    size="sm"
                                                                                    variant="tertiary"
                                                                                    onPress={() =>
                                                                                        adjust(
                                                                                            item,
                                                                                            expandWordLeft(
                                                                                                Array.from(
                                                                                                    item.container_text,
                                                                                                ),
                                                                                                range,
                                                                                            ),
                                                                                        )
                                                                                    }
                                                                                >
                                                                                    + слово слева
                                                                                </Button>
                                                                                <Button
                                                                                    size="sm"
                                                                                    variant="tertiary"
                                                                                    onPress={() =>
                                                                                        adjust(
                                                                                            item,
                                                                                            shrinkWordLeft(
                                                                                                Array.from(
                                                                                                    item.container_text,
                                                                                                ),
                                                                                                range,
                                                                                            ),
                                                                                        )
                                                                                    }
                                                                                >
                                                                                    − слово слева
                                                                                </Button>
                                                                                <Button
                                                                                    size="sm"
                                                                                    variant="tertiary"
                                                                                    onPress={() =>
                                                                                        adjust(
                                                                                            item,
                                                                                            expandWordRight(
                                                                                                Array.from(
                                                                                                    item.container_text,
                                                                                                ),
                                                                                                range,
                                                                                            ),
                                                                                        )
                                                                                    }
                                                                                >
                                                                                    + слово справа
                                                                                </Button>
                                                                                <Button
                                                                                    size="sm"
                                                                                    variant="tertiary"
                                                                                    onPress={() =>
                                                                                        adjust(
                                                                                            item,
                                                                                            shrinkWordRight(
                                                                                                Array.from(
                                                                                                    item.container_text,
                                                                                                ),
                                                                                                range,
                                                                                            ),
                                                                                        )
                                                                                    }
                                                                                >
                                                                                    − слово справа
                                                                                </Button>
                                                                            </div>
                                                                            <div className="review-card__adjust-row">
                                                                                {(
                                                                                    [
                                                                                        [
                                                                                            "+ символ слева",
                                                                                            {
                                                                                                ...range,
                                                                                                start:
                                                                                                    range.start -
                                                                                                    1,
                                                                                            },
                                                                                        ],
                                                                                        [
                                                                                            "− символ слева",
                                                                                            {
                                                                                                ...range,
                                                                                                start:
                                                                                                    range.start +
                                                                                                    1,
                                                                                            },
                                                                                        ],
                                                                                        [
                                                                                            "+ символ справа",
                                                                                            {
                                                                                                ...range,
                                                                                                end:
                                                                                                    range.end +
                                                                                                    1,
                                                                                            },
                                                                                        ],
                                                                                        [
                                                                                            "− символ справа",
                                                                                            {
                                                                                                ...range,
                                                                                                end:
                                                                                                    range.end -
                                                                                                    1,
                                                                                            },
                                                                                        ],
                                                                                    ] as const
                                                                                ).map(
                                                                                    ([
                                                                                        label,
                                                                                        bounds,
                                                                                    ]) => {
                                                                                        const value =
                                                                                            Array.from(
                                                                                                item.container_text,
                                                                                            );
                                                                                        return (
                                                                                            <Button
                                                                                                key={
                                                                                                    label
                                                                                                }
                                                                                                size="sm"
                                                                                                variant="tertiary"
                                                                                                isDisabled={
                                                                                                    reviewBusy ||
                                                                                                    bounds.start <
                                                                                                        0 ||
                                                                                                    bounds.end >
                                                                                                        value.length ||
                                                                                                    !value
                                                                                                        .slice(
                                                                                                            bounds.start,
                                                                                                            bounds.end,
                                                                                                        )
                                                                                                        .join(
                                                                                                            "",
                                                                                                        )
                                                                                                        .trim() ||
                                                                                                    bounds.start >=
                                                                                                        bounds.end
                                                                                                }
                                                                                                onPress={() =>
                                                                                                    adjust(
                                                                                                        item,
                                                                                                        bounds,
                                                                                                    )
                                                                                                }
                                                                                            >
                                                                                                {
                                                                                                    label
                                                                                                }
                                                                                            </Button>
                                                                                        );
                                                                                    },
                                                                                )}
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
                                                                            <Card
                                                                                variant="default"
                                                                                className="review-card__type-editor"
                                                                            >
                                                                                <LabelMenu
                                                                                    allowedTypes={
                                                                                        review.selectedTypes
                                                                                    }
                                                                                    label={`Тип для фрагмента ${item.text}`}
                                                                                    value={
                                                                                        typeDraft
                                                                                    }
                                                                                    onChange={(
                                                                                        label,
                                                                                    ) =>
                                                                                        setTypeChange(
                                                                                            {
                                                                                                id: item.id,
                                                                                                label,
                                                                                            },
                                                                                        )
                                                                                    }
                                                                                />
                                                                                <Button
                                                                                    size="sm"
                                                                                    variant="primary"
                                                                                    isDisabled={
                                                                                        typeDraft ===
                                                                                        item.label
                                                                                    }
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
                                                                            </Card>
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
                                        {reviewBusy && !previewFailed ? (
                                            <ReviewPreparationProgress label="Готовим предпросмотр…" />
                                        ) : null}
                                        <Button
                                            variant="tertiary"
                                            fullWidth
                                            isDisabled={
                                                reviewBusy ||
                                                conflicts.size > 0 ||
                                                !filtered.some(
                                                    (item) => item.decision === "pending",
                                                )
                                            }
                                            onPress={acceptVisible}
                                        >
                                            Принять оставшиеся предложения
                                        </Button>
                                        {pending > 0 && showingResult ? (
                                            <Card.Description>
                                                В предпросмотре видны и замены, которые ещё ждут
                                                решения.
                                            </Card.Description>
                                        ) : null}
                                    </div>
                                </>
                            ) : null}
                            {activeStep === 3 ? (
                                <div className="docx-review__step-summary docx-review__step-summary--complete">
                                    <Chip className="docx-review__step" size="sm" variant="soft">
                                        ШАГ 3 · ИТОГОВЫЙ ДОКУМЕНТ
                                    </Chip>
                                    <Card.Title>Результат готов</Card.Title>
                                    <Card.Description>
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
                                        . Подсветка в предпросмотре останется только на экране.
                                    </Card.Description>
                                    {resultFile ? (
                                        <>
                                            <AppliedTypesSummary counts={appliedCounts} />
                                            <ReviewQualitySummary proposals={proposals} />
                                        </>
                                    ) : null}
                                    {busy ? (
                                        <ReviewPreparationProgress label="Готовим итоговый DOCX…" />
                                    ) : null}
                                    <ReviewResultActions
                                        format="DOCX"
                                        ready={resultFile !== null && !busy}
                                        hasKeys={Boolean(resultKeys.trim())}
                                        showingResult={showingResult}
                                        onDownloadDocument={onDownloadDocument}
                                        onDownloadKeys={onDownloadKeys}
                                        onDownloadArchive={onDownloadArchive}
                                        onPrint={onPrint}
                                        onEmail={onEmail}
                                    />
                                </div>
                            ) : null}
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
                            {busy ? (
                                <p className="text-muted text-sm" role="status">
                                    Дождитесь подготовки предпросмотра…
                                </p>
                            ) : null}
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
                                {LABEL_CATALOGUE.filter(
                                    (item) =>
                                        !review.selectedTypes ||
                                        review.selectedTypes.includes(item.id),
                                ).map((label) => (
                                    <Menu.Item key={label.id} id={label.id} isDisabled={busy}>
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
