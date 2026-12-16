"use client";

import { Card, Checkbox, Dropdown, Label, Tabs, TextArea } from "@heroui/react";
import { useEffect, useMemo, useRef, useState } from "react";

import { profilesEnabled, type ProfileChoice } from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import { useProfileSetup } from "@/features/masking-profiles/use-profile-setup";
import { AcceptedProposalsToggle } from "@/features/masking/accepted-proposals-toggle";
import { ReviewQualitySummary } from "@/features/masking/review-quality-summary";
import { ReviewTypePicker } from "@/features/masking/review-type-picker";
import { SessionDocuments, type CurrentPdf } from "@/features/office/session-documents";
import { downloadArtifact, downloadUrl } from "@/features/protection/download";
import { cancelJob, waitForJobCompletion, type JobAccepted } from "@/shared/api/jobs";
import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { Button } from "@/shared/ui/button";
import { Scan as Page, EditPencil, Plus } from "@/shared/ui/icons";
import {
    ProcessingProgress,
    scanStages,
    type ProcessingSnapshot,
} from "@/shared/ui/processing-progress";

import {
    drawnBox,
    applyPdfDecision,
    canCoverCandidates,
    changePdfCandidate,
    editCandidate,
    nextPdfConflict,
    overlappingCandidates,
    pointInRaster,
    retypeCandidate,
    regionText,
    type Box,
    type PdfCandidate,
    type PdfReview,
} from "./model";

const roles: Record<string, string> = {
    unit_price: "Цена",
    vat_amount: "Сумма НДС",
    total: "Итого",
    money: "Сумма",
};

function TypeMenu({
    value,
    onChange,
    labels,
    disabled = false,
}: {
    value: string;
    onChange: (label: string) => void;
    labels: string[];
    disabled?: boolean;
}) {
    return (
        <Dropdown>
            <Button size="sm" variant="tertiary" isDisabled={disabled} aria-label="Тип области PDF">
                {LABEL_CATALOGUE.find((item) => item.id === value)?.title ?? "Выберите тип"}
            </Button>
            <Dropdown.Popover>
                <Dropdown.Menu
                    aria-label="Тип области PDF"
                    onAction={(key) => onChange(String(key))}
                >
                    {LABEL_CATALOGUE.filter((item) => labels.includes(item.id)).map((item) => (
                        <Dropdown.Item key={item.id} id={item.id} textValue={item.title}>
                            {item.title}
                        </Dropdown.Item>
                    ))}
                </Dropdown.Menu>
            </Dropdown.Popover>
        </Dropdown>
    );
}
async function checked(response: Response) {
    if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.detail ?? "Не удалось обработать PDF. Повторите попытку.");
    }
    return response;
}

async function fetchPdfReview(id: string, signal: AbortSignal): Promise<PdfReview> {
    return (
        await checked(await fetch(`/api/pdf-review/${id}`, { signal, cache: "no-store" }))
    ).json();
}

export function PdfWorkspace({
    strict = false,
    processingProfile,
    file,
    reviewJob,
    onChooseAnotherFile,
    officeEnabled = false,
    onOfficeReview,
    onSessionPdf,
}: {
    strict?: boolean;
    processingProfile?: "basic" | "enhanced" | "strict";
    onChooseAnotherFile: () => void;
    officeEnabled?: boolean;
    onOfficeReview?: (id: string) => void;
    onSessionPdf?: (pdf: CurrentPdf | null) => void;
} & (
    | { file: File; reviewJob?: never }
    | { file?: never; reviewJob: { job_id: string; filename: string } }
)) {
    const filename = file?.name ?? reviewJob?.filename ?? "PDF";
    const reviewJobId = reviewJob?.job_id;
    const profiles = useProfileSetup();
    const [selectedTypes, setSelectedTypes] = useState<string[] | undefined>(undefined);
    const [manualLabel, setManualLabel] = useState("person");
    const [review, setReview] = useState<PdfReview | null>(null);
    const [resumeAttempt, setResumeAttempt] = useState(0);
    const [candidates, setCandidates] = useState<PdfCandidate[]>([]);
    const [job, setJob] = useState<JobAccepted | null>(null);
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState<ProcessingSnapshot | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [step, setStep] = useState("1");
    const [pageNumber, setPageNumber] = useState(1);
    const [selected, setSelected] = useState<string | null>(null);
    const [focusedConflict, setFocusedConflict] = useState<readonly [string, string] | null>(null);
    const [selectedWarning, setSelectedWarning] = useState<{ page: number; index: number } | null>(
        null,
    );
    const [manualPages, setManualPages] = useState<number[]>([]);
    const [drawing, setDrawing] = useState<"add" | "edit" | null>(null);
    const [draft, setDraft] = useState<Box | null>(null);
    const [zoom, setZoom] = useState(100);
    const [result, setResult] = useState<Blob | null>(null);
    const [outputMode, setOutputMode] = useState<"irreversible" | "reversible">("irreversible");
    const [resultJob, setResultJob] = useState<JobAccepted | null>(null);
    const [resultUrl, setResultUrl] = useState<string | null>(null);
    const currentPdf = useMemo<CurrentPdf>(
        () => ({
            filename,
            status: result ? "confirmed" : busy ? "processing" : error ? "error" : "ready",
            previewUrl: resultUrl ?? undefined,
            open: () => setStep(result ? "3" : review ? "2" : "1"),
            edit: review ? () => setStep("2") : undefined,
            download: result ? () => downloadArtifact(result, "masked.pdf") : undefined,
            downloadKeys: resultJob
                ? () =>
                      downloadUrl(
                          `/api/pdf-results/${resultJob.job_id}/keys`,
                          "keys.yaml",
                          processingProfile,
                      )
                : undefined,
            downloadArchive: resultJob
                ? (encryptZip) =>
                      downloadUrl(
                          resultJob.result_url,
                          "pdf-with-keys.zip",
                          processingProfile,
                          encryptZip,
                      )
                : undefined,
        }),
        [filename, result, resultUrl, busy, error, review, resultJob, processingProfile],
    );
    useEffect(() => {
        onSessionPdf?.(currentPdf);
    }, [currentPdf, onSessionPdf]);
    useEffect(() => () => onSessionPdf?.(null), [onSessionPdf]);
    const [imageReady, setImageReady] = useState(false);
    const [acceptedExpanded, setAcceptedExpanded] = useState(false);
    const controller = useRef<AbortController | null>(null);
    const currentJob = useRef<JobAccepted | null>(null);
    const origin = useRef<[number, number] | null>(null);
    const viewport = useRef<HTMLDivElement | null>(null);
    const warningRegion = useRef<SVGRectElement | null>(null);
    const cardList = useRef<HTMLDivElement | null>(null);
    const [navigationEpoch, setNavigationEpoch] = useState(0);
    const page = review?.pages[pageNumber - 1];
    const warningRegions = page?.ocr_warning_regions ?? [];
    const activeWarning = selectedWarning?.page === pageNumber ? selectedWarning.index : null;
    const nextWarning =
        activeWarning === null ? 0 : (activeWarning + 1) % (warningRegions.length || 1);
    const pending = candidates.filter((c) => c.decision === "pending").length;
    const unreviewedPages =
        review?.pages.filter((p) => p.ocr_status !== "ready" && !manualPages.includes(p.page)) ??
        [];
    const unreviewed = unreviewedPages.length;
    const nextUnchecked = unreviewedPages.find((p) => p.page > pageNumber) ?? unreviewedPages[0];
    const canExport = !!review && !busy && !pending && !unreviewed;
    const selectedCandidate = candidates.find((c) => c.id === selected);
    const activeCandidates = candidates.filter((c) => !c.merged_into);
    const conflict = useMemo(
        () => nextPdfConflict(candidates, focusedConflict),
        [candidates, focusedConflict],
    );
    const acceptedCount = activeCandidates.filter((c) => c.decision === "accepted").length;
    const visibleCards = activeCandidates
        .filter((c) => c.decision !== "accepted" || c.id === selected)
        .toSorted((a, b) => Number(b.id === selected) - Number(a.id === selected));
    const regionLabel = review?.selected_types.includes(manualLabel)
        ? manualLabel
        : (review?.selected_types[0] ?? "person");
    useEffect(
        () => () => {
            controller.current?.abort();
            if (currentJob.current) void cancelJob(currentJob.current);
        },
        [],
    );
    useEffect(() => {
        controller.current?.abort();
        if (currentJob.current) void cancelJob(currentJob.current);
        currentJob.current = null;
        setBusy(false);
        setReview(null);
        setCandidates([]);
        setFocusedConflict(null);
        setManualPages([]);
        setSelectedWarning(null);
        setResult(null);
        setResultJob(null);
        setJob(null);
        setError(null);
        setStep("1");
        setOutputMode("irreversible");
    }, [file]);
    useEffect(() => {
        if (!reviewJobId) return;
        const request = new AbortController();
        setBusy(true);
        setError(null);
        void fetchPdfReview(reviewJobId, request.signal)
            .then((data) => {
                if (request.signal.aborted) return;
                setJob({
                    job_id: reviewJobId,
                    status: "succeeded",
                    status_url: `/api/jobs/${reviewJobId}`,
                    result_url: `/api/jobs/${reviewJobId}/result`,
                });
                setReview(data);
                const proposals = data.pages.flatMap((page) => page.candidates);
                setCandidates(proposals);
                setFocusedConflict(null);
                setSelected(proposals[0]?.id ?? null);
                setPageNumber(proposals[0]?.page ?? 1);
                setStep("2");
            })
            .catch((cause) => {
                if (!request.signal.aborted)
                    setError(cause instanceof Error ? cause.message : "Не удалось открыть PDF.");
            })
            .finally(() => {
                if (!request.signal.aborted) setBusy(false);
            });
        return () => request.abort();
    }, [reviewJobId, resumeAttempt]);
    useEffect(() => {
        if (!result) {
            setResultUrl(null);
            return;
        }
        const url = URL.createObjectURL(result);
        setResultUrl(url);
        return () => URL.revokeObjectURL(url);
    }, [result]);
    useEffect(() => {
        setImageReady(false);
    }, [job?.job_id, pageNumber]);
    useEffect(() => {
        const container = viewport.current;
        if (!imageReady || !container) return;
        const ids = focusedConflict ?? (selected ? [selected] : []);
        const markers =
            activeWarning !== null
                ? [warningRegion.current]
                : ids.map((id) => container.querySelector(`#${CSS.escape(`pdf-region-${id}`)}`));
        if (markers.length === 0 || markers.some((marker) => !marker)) return;
        if (
            (activeWarning !== null || focusedConflict) &&
            window.matchMedia("(width < 64rem)").matches
        ) {
            container.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        }
        const surface = container.getBoundingClientRect();
        const bounds = markers.flatMap((marker) =>
            marker ? [marker.getBoundingClientRect()] : [],
        );
        const centerY =
            (Math.min(...bounds.map((rect) => rect.top)) +
                Math.max(...bounds.map((rect) => rect.bottom))) /
            2;
        const centerX =
            (Math.min(...bounds.map((rect) => rect.left)) +
                Math.max(...bounds.map((rect) => rect.right))) /
            2;
        container.scrollTo({
            top: container.scrollTop + centerY - surface.top - surface.height / 2,
            left: container.scrollLeft + centerX - surface.left - surface.width / 2,
            behavior: "instant",
        });
    }, [activeWarning, focusedConflict, imageReady, selected, pageNumber, navigationEpoch, zoom]);

    function update(items: PdfCandidate[]) {
        setFocusedConflict(null);
        setCandidates(items);
        setResult(null);
        setResultJob(null);
        setError(null);
    }
    function select(item: PdfCandidate, conflictIds?: readonly [string, string]) {
        setPageNumber(item.page);
        setFocusedConflict(conflictIds ?? null);
        setSelected(item.id);
        setSelectedWarning(null);
        setNavigationEpoch((n) => n + 1);
        setDrawing(null);
        setDraft(null);
    }

    function showNextConflict() {
        if (!conflict) return;
        const [first, second] = conflict;
        select(first.decision === "pending" || second.decision !== "pending" ? first : second, [
            first.id,
            second.id,
        ]);
        cardList.current?.scrollTo({ top: 0 });
    }

    function showNextWarning() {
        setFocusedConflict(null);
        setSelected(null);
        setSelectedWarning({ page: pageNumber, index: nextWarning });
        setDrawing(null);
        setDraft(null);
        setNavigationEpoch((n) => n + 1);
    }
    async function analyze(profile?: ProfileChoice) {
        const labels = profile?.attributes ?? selectedTypes;
        if (!file || !labels?.length) return;
        setSelectedTypes(labels);
        controller.current?.abort();
        const request = new AbortController();
        controller.current = request;
        setBusy(true);
        setReview(null);
        update([]);
        setManualPages([]);
        setProgress(null);
        try {
            const form = new FormData();
            form.set("file", file);
            if (processingProfile) form.set("processing_profile", processingProfile);
            else if (strict) form.set("strict", "1");
            form.set("selected_types", JSON.stringify(labels));
            if (profile?.snapshot) form.set("profile_snapshot", JSON.stringify(profile.snapshot));
            const accepted = (await (
                await checked(
                    await fetch("/api/review-pdf", {
                        method: "POST",
                        body: form,
                        signal: request.signal,
                    }),
                )
            ).json()) as JobAccepted;
            if (request.signal.aborted) {
                void cancelJob(accepted);
                return;
            }
            setJob(accepted);
            currentJob.current = accepted;
            await waitForJobCompletion(accepted, request.signal, (status) => setProgress(status));
            const data = await fetchPdfReview(accepted.job_id, request.signal);
            if (request.signal.aborted) return;
            setReview(data);
            setSelectedWarning(null);
            setCandidates(data.pages.flatMap((p) => p.candidates));
            setPageNumber(1);
            setStep("2");
            const first = data.pages.flatMap((p) => p.candidates)[0];
            if (first) select(first);
        } catch (cause) {
            if (!request.signal.aborted)
                setError(cause instanceof Error ? cause.message : "Не удалось подготовить PDF.");
        } finally {
            if (!request.signal.aborted) setBusy(false);
        }
    }
    function decide(item: PdfCandidate, decision: PdfCandidate["decision"], merge = false) {
        let updated: PdfCandidate[];
        try {
            updated = applyPdfDecision(candidates, item.id, decision, merge);
        } catch {
            setError("Области пересекаются. Объедините их в общую область или уточните границы.");
            return;
        }
        update(updated);
        setAcceptedExpanded(false);
        const index = updated.findIndex((c) => c.id === item.id);
        const next = [...updated.slice(index + 1), ...updated.slice(0, index)].find(
            (c) => c.decision === "pending",
        );
        if (next) select(next);
        else setSelected(null);
        cardList.current?.scrollTo({ top: 0 });
    }
    function resizeCandidate(item: PdfCandidate, box: Box) {
        const source = review?.pages.find((p) => p.page === item.page);
        update(
            changePdfCandidate(candidates, {
                ...editCandidate(item, box),
                text: source ? regionText(source, box) || item.text : item.text,
            }),
        );
    }
    async function generate() {
        if (!review || !job || !canExport) return;
        controller.current?.abort();
        const request = new AbortController();
        controller.current = request;
        setBusy(true);
        setProgress(null);
        setError(null);
        try {
            const response = await checked(
                await fetch("/api/apply-pdf-review", {
                    method: "POST",
                    signal: request.signal,
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        job_id: job.job_id,
                        analysis_id: review.analysis_id,
                        source_sha256: review.source_sha256,
                        selected_types: review.selected_types,
                        decisions: candidates,
                        manual_reviewed: manualPages,
                        output_mode: outputMode,
                        ...(strict ? { strict: true } : {}),
                    }),
                }),
            );
            let pdf: Blob;
            if (response.status === 202) {
                const accepted = (await response.json()) as JobAccepted;
                if (request.signal.aborted) {
                    void cancelJob(accepted);
                    return;
                }
                currentJob.current = accepted;
                await waitForJobCompletion(accepted, request.signal, (status) =>
                    setProgress(status),
                );
                pdf = await (
                    await checked(
                        await fetch(`/api/pdf-results/${accepted.job_id}/pdf`, {
                            signal: request.signal,
                            cache: "no-store",
                        }),
                    )
                ).blob();
                if (request.signal.aborted) return;
                setResultJob(accepted);
            } else {
                pdf = await response.blob();
                setResultJob(null);
            }
            if (request.signal.aborted) return;
            setResult(pdf);
            setStep("3");
        } catch (cause) {
            if (request.signal.aborted) return;
            setError(cause instanceof Error ? cause.message : "Не удалось сформировать PDF.");
        } finally {
            if (!request.signal.aborted) setBusy(false);
        }
    }
    function finishDraw(event: React.PointerEvent<SVGSVGElement>) {
        if (!page || !origin.current || !drawing) return;
        const end = pointInRaster(
            event.clientX,
            event.clientY,
            event.currentTarget.getBoundingClientRect(),
            page,
        );
        const box = drawnBox(origin.current, end);
        origin.current = null;
        setDraft(null);
        if (!box) return;
        if (drawing === "edit" && selectedCandidate) resizeCandidate(selectedCandidate, box);
        else {
            const item: PdfCandidate = {
                label: regionLabel,
                label_title:
                    LABEL_CATALOGUE.find((item) => item.id === regionLabel)?.title ?? regionLabel,
                id: `manual-${crypto.randomUUID()}`,
                page: page.page,
                raster_sha256: page.raster_sha256,
                text: regionText(page, box) || "Ручная область",
                value: null,
                currency: null,
                role: regionLabel === "amount" ? "money" : "entity",
                reason: "Добавлено оператором",
                warnings: [],
                box,
                regions: [box],
                decision: "pending",
                review_kind: "manual",
                origin: "manual",
            };
            update([...candidates, item]);
            setSelected(item.id);
        }
        setDrawing(null);
    }
    if (file && profiles.open)
        return (
            <ProfileScreen
                fileName={filename}
                format="pdf"
                initialChoice={profiles.draft}
                hasReview={review !== null}
                onDraft={profiles.setDraft}
                onBack={() => profiles.setOpen(false)}
                onAnalyze={(choice) => {
                    profiles.apply(choice);
                    void analyze(choice);
                }}
            />
        );

    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3" data-testid="pdf-workspace">
            {busy || review || error ? (
                <ProcessingProgress
                    stages={scanStages}
                    step={
                        result
                            ? 4
                            : review
                              ? busy || error
                                  ? 3
                                  : 2
                              : progress?.phase === "detection" || progress?.phase === "archive"
                                ? 1
                                : 0
                    }
                    label={
                        result
                            ? "Готово к скачиванию"
                            : error && !busy
                              ? "Обработка остановлена"
                              : review
                                ? busy
                                    ? "Формируем PDF"
                                    : `Осталось решений: ${pending} · Страниц на проверке: ${unreviewed}`
                                : progress?.phase === "detection"
                                  ? "Распознаём страницы"
                                  : "Проверяем PDF"
                    }
                    value={progress?.progress || undefined}
                    working={busy}
                    state={
                        error && !busy ? "error" : review && !busy && !result ? "review" : "active"
                    }
                />
            ) : null}
            {file && profilesEnabled ? (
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
            <Card className="shrink-0 p-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <Tabs
                        selectedKey={step}
                        onSelectionChange={(key) => {
                            setStep(String(key));
                            setDrawing(null);
                        }}
                    >
                        <Tabs.ListContainer>
                            <Tabs.List aria-label="Этап PDF">
                                {(reviewJobId ? ["2", "3"] : ["1", "2", "3"]).map((id) => (
                                    <Tabs.Tab
                                        key={id}
                                        id={id}
                                        isDisabled={
                                            (id === "2" && !review) || (id === "3" && !result)
                                        }
                                    >
                                        <span className="whitespace-nowrap">Шаг {id}</span>
                                        <Tabs.Indicator />
                                    </Tabs.Tab>
                                ))}
                            </Tabs.List>
                        </Tabs.ListContainer>
                    </Tabs>
                    <Button size="sm" variant="outline" onPress={onChooseAnotherFile}>
                        {reviewJobId ? "Назад к заданиям" : "Выбрать другой файл"}
                    </Button>
                </div>
            </Card>
            {error ? (
                <p role="alert" className="text-danger px-3 text-sm">
                    {error}
                </p>
            ) : null}
            {error && reviewJobId && !review && !busy && (
                <div className="px-3">
                    <Button size="sm" onPress={() => setResumeAttempt((attempt) => attempt + 1)}>
                        Повторить открытие рецензии
                    </Button>
                </div>
            )}
            {file && step === "1" ? (
                <Card className="mx-auto w-full max-w-2xl">
                    <Card.Header>
                        <Page aria-hidden className="text-accent size-6" />
                        <Card.Title>PDF со сканера · поиск данных</Card.Title>
                        <Card.Description>{filename}</Card.Description>
                    </Card.Header>
                    <Card.Content className="flex flex-col gap-4">
                        <p>
                            Страницы распознаются локально. Проверьте каждый найденный фрагмент по
                            скану: OCR может ошибаться в цифрах и пропускать данные.
                        </p>
                        {!profilesEnabled ? (
                            <ReviewTypePicker
                                format="pdf"
                                value={selectedTypes}
                                onChange={(labels) => {
                                    controller.current?.abort();
                                    if (currentJob.current) void cancelJob(currentJob.current);
                                    setSelectedTypes(labels);
                                    setBusy(false);
                                    setReview(null);
                                    update([]);
                                    setManualPages([]);
                                }}
                            />
                        ) : null}
                        <p className="text-muted text-sm">
                            До 25 МБ и 40 страниц; 200 DPI, до 10 млн пикселей на страницу, 10 минут
                            на задание, 768 МБ памяти, одна обработка PDF одновременно.
                        </p>
                        <p className="text-warning text-sm">
                            По умолчанию маскирование необратимо. Перед выгрузкой можно явно выбрать
                            PDF с отдельными ключами восстановления. Поискового OCR-слоя в
                            результате нет. Ошибки OCR требуют ручной проверки страницы.
                        </p>
                        <Button
                            onPress={() =>
                                profilesEnabled ? profiles.setOpen(true) : void analyze()
                            }
                            isDisabled={busy || (!profilesEnabled && !selectedTypes?.length)}
                        >
                            Начать проверку PDF
                        </Button>
                        {busy ? (
                            <Button
                                variant="tertiary"
                                onPress={() => {
                                    controller.current?.abort();
                                    if (currentJob.current) void cancelJob(currentJob.current);
                                    setBusy(false);
                                }}
                            >
                                Отменить обработку
                            </Button>
                        ) : null}
                    </Card.Content>
                </Card>
            ) : step === "3" && resultUrl ? (
                <SessionDocuments
                    pdf={{
                        ...currentPdf,
                        details: (
                            <details>
                                <summary className="cursor-pointer text-sm">
                                    Итоги проверки PDF
                                </summary>
                                <ReviewQualitySummary
                                    proposals={activeCandidates.map((candidate) => ({
                                        label: candidate.label,
                                        dictionary_match: candidate.dictionary_match,
                                        decision: candidate.decision,
                                        origin: candidate.origin,
                                        manuallyCorrected:
                                            candidate.review_kind === "manual" &&
                                            candidate.origin !== "manual",
                                    }))}
                                />
                                <p className="text-muted text-sm">
                                    Принятые области закрыты на уровне пикселей. Непринятые значения
                                    остаются видимыми. Проверьте весь результат перед передачей.
                                </p>
                            </details>
                        ),
                    }}
                    officeEnabled={officeEnabled}
                    onBack={onChooseAnotherFile}
                    onReview={onOfficeReview ?? (() => {})}
                />
            ) : page && review && job ? (
                <div className="grid min-h-0 flex-1 gap-3 overflow-auto lg:grid-cols-[minmax(0,2fr)_minmax(20rem,1fr)] lg:overflow-hidden">
                    <Card className="flex min-h-0 min-w-0 flex-col p-3">
                        <div className="flex flex-wrap items-center gap-2 pb-3">
                            <Button
                                size="sm"
                                variant="tertiary"
                                isDisabled={pageNumber === 1}
                                onPress={() => {
                                    setPageNumber((n) => n - 1);
                                    setFocusedConflict(null);
                                    setDrawing(null);
                                }}
                            >
                                Предыдущая
                            </Button>
                            <span className="text-sm">
                                Страница {pageNumber} / {review.pages.length}
                            </span>
                            <Button
                                size="sm"
                                variant="tertiary"
                                isDisabled={pageNumber === review.pages.length}
                                onPress={() => {
                                    setPageNumber((n) => n + 1);
                                    setFocusedConflict(null);
                                    setDrawing(null);
                                }}
                            >
                                Следующая
                            </Button>
                            <Button
                                size="sm"
                                variant="ghost"
                                aria-label="Уменьшить масштаб"
                                onPress={() => setZoom((z) => Math.max(50, z - 25))}
                            >
                                −
                            </Button>
                            <span>{zoom}%</span>
                            <Button
                                size="sm"
                                variant="ghost"
                                aria-label="Увеличить масштаб"
                                onPress={() => setZoom((z) => Math.min(250, z + 25))}
                            >
                                +
                            </Button>
                        </div>
                        <div className="flex flex-wrap gap-2 pb-3">
                            <TypeMenu
                                value={regionLabel}
                                onChange={setManualLabel}
                                labels={review.selected_types}
                                disabled={busy || !imageReady}
                            />
                            <Button
                                size="sm"
                                variant={drawing === "add" ? "secondary" : "tertiary"}
                                isDisabled={!imageReady || busy}
                                onPress={() => setDrawing("add")}
                            >
                                <Plus className="size-4" aria-hidden />
                                Добавить ручную маску
                            </Button>
                            <Button
                                size="sm"
                                variant="tertiary"
                                isDisabled={
                                    !selectedCandidate ||
                                    selectedCandidate.page !== pageNumber ||
                                    !imageReady ||
                                    busy
                                }
                                onPress={() => setDrawing("edit")}
                            >
                                <EditPencil className="size-4" aria-hidden />
                                Изменить область
                            </Button>
                        </div>
                        {drawing ? (
                            <p role="status" className="pb-2 text-sm">
                                Выделите прямоугольник мышью или пальцем на скане. Затем нажмите
                                «Принять».
                            </p>
                        ) : null}
                        {page.ocr_status !== "ready" ? (
                            <div className="bg-warning/10 mb-3 rounded-lg p-3">
                                {warningRegions.length ? (
                                    <button
                                        type="button"
                                        className="block w-full cursor-pointer rounded-sm text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                                        onClick={showNextWarning}
                                    >
                                        <span className="block">
                                            OCR объединил текст из разных строк таблицы. Сверьте
                                            выделенные места со сканом и добавьте нужные маски.
                                        </span>
                                        <span className="mt-1 block font-medium underline">
                                            {warningRegions.length === 1
                                                ? "Показать участок на скане"
                                                : `Показать участок ${nextWarning + 1} из ${warningRegions.length}`}
                                        </span>
                                    </button>
                                ) : (
                                    <p className="text-sm">
                                        {page.ocr_status === "error"
                                            ? "OCR не прочитал страницу. Она не проверена автоматически."
                                            : page.ocr_status === "partial"
                                              ? "OCR объединил текст из разных строк таблицы."
                                              : "Автоматический поиск выключен."}{" "}
                                        Проверьте страницу вручную, добавьте нужные маски.
                                    </p>
                                )}
                                <Checkbox
                                    isSelected={manualPages.includes(pageNumber)}
                                    onChange={(value) => {
                                        setManualPages((p) =>
                                            value
                                                ? [...p, pageNumber]
                                                : p.filter((n) => n !== pageNumber),
                                        );
                                        setResult(null);
                                    }}
                                >
                                    <Checkbox.Content>
                                        <Checkbox.Control>
                                            <Checkbox.Indicator />
                                        </Checkbox.Control>
                                        Ручная проверка страницы завершена
                                    </Checkbox.Content>
                                </Checkbox>
                            </div>
                        ) : null}
                        <div
                            className="bg-default min-h-[50vh] flex-1 overflow-auto"
                            data-testid="pdf-scroll"
                            ref={viewport}
                        >
                            <div
                                className="relative"
                                style={{
                                    width: `${zoom}%`,
                                    minWidth: "18rem",
                                    aspectRatio: `${page.width}/${page.height}`,
                                }}
                            >
                                {/* Canonical pixels are identical to the export source; CSS zoom never changes their coordinates. */}
                                <img
                                    src={`/api/pdf-review/${job.job_id}/pages/${pageNumber}`}
                                    alt={`Скан страницы ${pageNumber}`}
                                    className="absolute inset-0 h-full w-full"
                                    onLoad={() => setImageReady(true)}
                                    onError={() => {
                                        setImageReady(false);
                                        setError(
                                            "Не удалось загрузить страницу. Повторите анализ.",
                                        );
                                    }}
                                />
                                <svg
                                    role="group"
                                    aria-label={`Области страницы ${pageNumber}`}
                                    className="absolute inset-0 h-full w-full"
                                    style={{
                                        touchAction: drawing ? "none" : "auto",
                                        cursor: drawing ? "crosshair" : "default",
                                    }}
                                    viewBox={`0 0 ${page.width} ${page.height}`}
                                    onPointerDown={(event) => {
                                        if (!drawing) return;
                                        event.currentTarget.setPointerCapture(event.pointerId);
                                        origin.current = pointInRaster(
                                            event.clientX,
                                            event.clientY,
                                            event.currentTarget.getBoundingClientRect(),
                                            page,
                                        );
                                    }}
                                    onPointerMove={(event) => {
                                        if (origin.current && drawing)
                                            setDraft(
                                                drawnBox(
                                                    origin.current,
                                                    pointInRaster(
                                                        event.clientX,
                                                        event.clientY,
                                                        event.currentTarget.getBoundingClientRect(),
                                                        page,
                                                    ),
                                                ),
                                            );
                                    }}
                                    onPointerUp={finishDraw}
                                    onPointerCancel={() => {
                                        origin.current = null;
                                        setDraft(null);
                                    }}
                                >
                                    <g pointerEvents="none" aria-hidden="true">
                                        {warningRegions.map(([x1, y1, x2, y2], index) => (
                                            <rect
                                                key={index}
                                                ref={index === activeWarning ? warningRegion : null}
                                                data-testid="pdf-ocr-warning-region"
                                                data-active={index === activeWarning}
                                                x={x1}
                                                y={y1}
                                                width={x2 - x1}
                                                height={y2 - y1}
                                                fill="var(--warning)"
                                                fillOpacity={index === activeWarning ? 0.24 : 0.05}
                                                stroke="var(--warning)"
                                                strokeWidth={index === activeWarning ? 3 : 2}
                                                strokeDasharray="6 4"
                                                vectorEffect="non-scaling-stroke"
                                            />
                                        ))}
                                    </g>
                                    {activeCandidates
                                        .filter((c) => c.page === pageNumber)
                                        .map((c) => (
                                            <g
                                                key={c.id}
                                                id={`pdf-region-${c.id}`}
                                                className="pdf-review__region"
                                                role="button"
                                                tabIndex={0}
                                                aria-label={`Область ${c.text}`}
                                                aria-pressed={selected === c.id}
                                                data-pdf-conflict={
                                                    focusedConflict?.includes(c.id) || undefined
                                                }
                                                onClick={() => {
                                                    if (!drawing) select(c);
                                                }}
                                                onKeyDown={(event) => {
                                                    if (
                                                        event.key === "Enter" ||
                                                        event.key === " "
                                                    ) {
                                                        event.preventDefault();
                                                        select(c);
                                                    }
                                                }}
                                            >
                                                {c.regions.map((b, i) => (
                                                    <rect
                                                        key={i}
                                                        x={b[0]}
                                                        y={b[1]}
                                                        width={b[2] - b[0]}
                                                        height={b[3] - b[1]}
                                                        fill={
                                                            focusedConflict?.includes(c.id)
                                                                ? "var(--warning)"
                                                                : selected === c.id
                                                                  ? "var(--accent)"
                                                                  : "transparent"
                                                        }
                                                        fillOpacity={
                                                            focusedConflict?.includes(c.id) ||
                                                            selected === c.id
                                                                ? 0.14
                                                                : 0
                                                        }
                                                        stroke={
                                                            focusedConflict?.includes(c.id)
                                                                ? "var(--warning)"
                                                                : c.decision === "accepted"
                                                                  ? "var(--success)"
                                                                  : c.decision === "rejected"
                                                                    ? "var(--muted)"
                                                                    : "var(--accent)"
                                                        }
                                                        strokeWidth={
                                                            focusedConflict?.includes(c.id) ||
                                                            selected === c.id
                                                                ? 3
                                                                : 1
                                                        }
                                                        strokeDasharray={
                                                            focusedConflict?.[1] === c.id
                                                                ? "6 4"
                                                                : undefined
                                                        }
                                                        vectorEffect="non-scaling-stroke"
                                                    />
                                                ))}
                                            </g>
                                        ))}
                                    {draft ? (
                                        <rect
                                            x={draft[0]}
                                            y={draft[1]}
                                            width={draft[2] - draft[0]}
                                            height={draft[3] - draft[1]}
                                            fill="none"
                                            stroke="var(--accent)"
                                            strokeWidth={3}
                                            vectorEffect="non-scaling-stroke"
                                        />
                                    ) : null}
                                </svg>
                            </div>
                        </div>
                        {!imageReady ? <p role="status">Готовим предпросмотр…</p> : null}
                    </Card>
                    <Card className="flex min-h-0 min-w-0 flex-col">
                        <Card.Header>
                            <Card.Title>Проверка данных PDF</Card.Title>
                            <Card.Description>
                                Областей: {activeCandidates.length} · На проверке: {pending}. OCR —
                                предложение, решение принимаете вы.
                            </Card.Description>
                            <span className="sr-only">Принято: {acceptedCount}</span>
                            {acceptedCount > 0 ? (
                                <AcceptedProposalsToggle
                                    count={acceptedCount}
                                    expanded={acceptedExpanded}
                                    onToggle={() => setAcceptedExpanded((value) => !value)}
                                />
                            ) : null}
                            {acceptedExpanded ? (
                                <div
                                    className="flex max-h-32 flex-col overflow-auto"
                                    aria-label="Принятые области PDF"
                                >
                                    {activeCandidates
                                        .filter((c) => c.decision === "accepted")
                                        .map((c) => (
                                            <Button
                                                key={c.id}
                                                size="sm"
                                                variant="ghost"
                                                onPress={() => select(c)}
                                            >
                                                Стр. {c.page} · {c.text}
                                            </Button>
                                        ))}
                                </div>
                            ) : null}
                        </Card.Header>
                        <section className="flex shrink-0 flex-col gap-2 px-4 pb-3">
                            <fieldset
                                className="flex w-full flex-col gap-2 text-sm"
                                disabled={busy}
                            >
                                <legend className="font-medium">Способ сохранения PDF</legend>
                                {(
                                    [
                                        ["irreversible", "Необратимый PDF"],
                                        ["reversible", "PDF с ключами восстановления"],
                                    ] as const
                                ).map(([mode, label]) => (
                                    <label key={mode} className="flex items-start gap-2">
                                        <input
                                            type="radio"
                                            name="pdf-output-mode"
                                            value={mode}
                                            checked={outputMode === mode}
                                            onChange={() => {
                                                setOutputMode(mode);
                                                setResult(null);
                                                setResultJob(null);
                                            }}
                                        />
                                        {label}
                                    </label>
                                ))}
                                {outputMode === "reversible" ? (
                                    <p className="text-warning">
                                        YAML содержит изображения скрытых областей. Храните ключи
                                        отдельно: с ними можно восстановить пиксели подготовленных
                                        страниц. SHA-256 связывает пару файлов, но не шифрует и не
                                        подтверждает автора.
                                    </p>
                                ) : (
                                    <p className="text-muted">
                                        Без YAML и возможности восстановления.
                                    </p>
                                )}
                            </fieldset>
                            <p id="pdf-export-status" role="status" className="text-muted text-sm">
                                Осталось решений: {pending} · Непроверенных страниц: {unreviewed}
                            </p>
                            {nextUnchecked && nextUnchecked.page !== pageNumber ? (
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    className="self-start"
                                    isDisabled={busy}
                                    onPress={() => {
                                        setPageNumber(nextUnchecked.page);
                                        setFocusedConflict(null);
                                        setDrawing(null);
                                        setDraft(null);
                                    }}
                                >
                                    Проверить страницу {nextUnchecked.page}
                                </Button>
                            ) : null}
                            {conflict && (
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    className="self-start"
                                    isDisabled={busy}
                                    onPress={showNextConflict}
                                >
                                    К следующему пересечению
                                </Button>
                            )}
                            <Button
                                className="w-full"
                                aria-describedby="pdf-export-status"
                                isDisabled={!canExport}
                                onPress={() => void generate()}
                            >
                                {busy ? "Формируем PDF…" : "Сформировать PDF"}
                            </Button>
                        </section>
                        <Card.Content
                            ref={cardList}
                            className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto"
                            data-testid="pdf-cards"
                        >
                            {visibleCards.map((c) => {
                                const overlaps = overlappingCandidates(c, candidates);
                                const canMerge =
                                    overlaps.length > 0 && canCoverCandidates(c, overlaps);
                                return (
                                    <Card
                                        key={c.id}
                                        variant={c.id === selected ? "secondary" : "default"}
                                        className={`pdf-review__proposal shrink-0 ${c.id === selected ? "is-selected" : ""}`}
                                        data-testid={`pdf-card-${c.id}`}
                                    >
                                        <Card.Header>
                                            <Button
                                                variant="ghost"
                                                className="h-auto justify-start text-left whitespace-normal"
                                                onPress={() => select(c)}
                                            >
                                                Стр. {c.page} · {c.text}
                                            </Button>
                                            <Card.Description>
                                                {c.label_title}
                                                {c.label === "amount"
                                                    ? ` · ${roles[c.role] ?? "Сумма"}`
                                                    : ""}
                                                {c.label === "amount"
                                                    ? ` · ${c.currency ?? "Валюта не распознана"}`
                                                    : c.dictionary_match
                                                      ? " · По словарю"
                                                      : ""}{" "}
                                                ·{" "}
                                                {c.decision === "pending"
                                                    ? "На проверке"
                                                    : c.decision === "accepted"
                                                      ? "Принято"
                                                      : "Отклонено"}
                                            </Card.Description>
                                        </Card.Header>
                                        <Card.Content className="text-sm">
                                            <p>{c.reason}</p>
                                            {overlaps.length > 0 ? (
                                                <div role="note" className="flex flex-col gap-2">
                                                    <p>
                                                        {canMerge
                                                            ? "При принятии найденные внутри фрагменты войдут в одну общую маску:"
                                                            : "Область пересекает найденные фрагменты. Уточните границы или объедините области:"}
                                                    </p>
                                                    <ul className="list-inside list-disc">
                                                        {overlaps.map((other) => (
                                                            <li key={other.id}>
                                                                {other.label_title}: {other.text}
                                                                {other.decision === "rejected"
                                                                    ? " (ранее отклонено)"
                                                                    : ""}
                                                            </li>
                                                        ))}
                                                    </ul>
                                                    {c.review_kind === "manual" && !canMerge ? (
                                                        <Button
                                                            size="sm"
                                                            variant="tertiary"
                                                            isDisabled={busy || !imageReady}
                                                            onPress={() => {
                                                                const boxes = [
                                                                    c,
                                                                    ...overlaps,
                                                                ].flatMap((item) => item.regions);
                                                                resizeCandidate(c, [
                                                                    Math.min(
                                                                        ...boxes.map((b) => b[0]),
                                                                    ),
                                                                    Math.min(
                                                                        ...boxes.map((b) => b[1]),
                                                                    ),
                                                                    Math.max(
                                                                        ...boxes.map((b) => b[2]),
                                                                    ),
                                                                    Math.max(
                                                                        ...boxes.map((b) => b[3]),
                                                                    ),
                                                                ]);
                                                            }}
                                                        >
                                                            Объединить области
                                                        </Button>
                                                    ) : null}
                                                </div>
                                            ) : null}
                                            {c.review_kind === "manual" ? (
                                                <div className="my-2">
                                                    <Label htmlFor={`pdf-text-${c.id}`}>
                                                        Полный текст области — сверьте со сканом
                                                    </Label>
                                                    <TextArea
                                                        id={`pdf-text-${c.id}`}
                                                        className="w-full"
                                                        rows={3}
                                                        value={c.text}
                                                        disabled={busy}
                                                        onChange={(event) =>
                                                            update(
                                                                changePdfCandidate(candidates, {
                                                                    ...c,
                                                                    text: event.target.value,
                                                                    decision: "pending",
                                                                }),
                                                            )
                                                        }
                                                    />
                                                </div>
                                            ) : null}
                                            {candidates.some(
                                                (item) => item.merged_into === c.id,
                                            ) ? (
                                                <p>
                                                    Одна общая маска · Включено найденных областей:{" "}
                                                    {
                                                        candidates.filter(
                                                            (item) => item.merged_into === c.id,
                                                        ).length
                                                    }
                                                </p>
                                            ) : null}
                                            <TypeMenu
                                                value={c.label}
                                                labels={review.selected_types}
                                                disabled={busy}
                                                onChange={(label) =>
                                                    update(
                                                        changePdfCandidate(
                                                            candidates,
                                                            retypeCandidate(
                                                                c,
                                                                label,
                                                                LABEL_CATALOGUE.find(
                                                                    (row) => row.id === label,
                                                                )?.title ?? label,
                                                            ),
                                                        ),
                                                    )
                                                }
                                            />
                                            {c.warnings.map((w, i) => (
                                                <p key={i} className="text-foreground">
                                                    {w}
                                                </p>
                                            ))}
                                        </Card.Content>
                                        <Card.Footer className="flex flex-wrap gap-2">
                                            <Button
                                                size="sm"
                                                isDisabled={
                                                    busy ||
                                                    !imageReady ||
                                                    c.page !== pageNumber ||
                                                    (overlaps.length > 0 && !canMerge)
                                                }
                                                onPress={() => decide(c, "accepted", canMerge)}
                                            >
                                                {canMerge ? "Принять общую область" : "Принять"}
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="danger-soft"
                                                isDisabled={busy}
                                                onPress={() => decide(c, "rejected")}
                                            >
                                                Отклонить
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="tertiary"
                                                isDisabled={busy || !imageReady}
                                                onPress={() => {
                                                    select(c);
                                                    setDrawing("edit");
                                                }}
                                            >
                                                Изменить область
                                            </Button>
                                        </Card.Footer>
                                    </Card>
                                );
                            })}
                            {!candidates.length ? (
                                <p>
                                    Выбранных данных не найдено. Это не гарантирует их отсутствия.
                                    Проверьте страницы и добавьте пропущенные области вручную.
                                </p>
                            ) : null}
                        </Card.Content>
                    </Card>
                </div>
            ) : null}
        </div>
    );
}
