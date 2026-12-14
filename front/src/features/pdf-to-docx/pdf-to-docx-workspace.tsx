"use client";

import { Card, Checkbox, Dropdown, Label } from "@heroui/react";
import JSZip from "jszip";
import { useEffect, useRef, useState } from "react";

import type { ProfileChoice } from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import { useProfileSetup } from "@/features/masking-profiles/use-profile-setup";
import type { MoneyItem } from "@/features/masking/xlsx-money-review";
import { cancelJob, waitForJobCompletion, type JobAccepted } from "@/shared/api/jobs";
import { Button } from "@/shared/ui/button";
import { ProcessingProgress, scanStages } from "@/shared/ui/processing-progress";

export type PdfImportContext = {
    version: 1;
    source_sha256: string;
    money_review: {
        source_sha256: string;
        manual: {
            sheet: string;
            row: number;
            column: number;
            value: string;
            start: number;
            end: number;
        }[];
        decisions: { id: string; decision: "pending" }[];
    };
    candidates: (MoneyItem & { pdf_import_header: string })[];
};

import { applyAutoTextPatches, checkAutomaticPage, type AutoTextPatch } from "./ocr-auto-page";
import { reviewCells, type OcrCell } from "./ocr-cell-review";
import { OcrPageEditor, type OcrBlock } from "./ocr-page-editor";
import { parsePdfAccepted, pdfResponseFailure, PdfRequestError } from "./pdf-request";
type Page = {
    page: number;
    width?: number;
    height?: number;
    raster_sha256: string;
    status: string;
    warnings: string[];
    blocks: OcrBlock[];
    words?: { id: number; text: string; box: number[]; original_ids: number[] }[];
    checked?: boolean;
    acceptance?: "document";
};
type Review = { analysis_id: string; source_sha256: string; pages: Page[] };

export type PdfToDocxWorkspaceProps = {
    file: File;
    destination?: "docx" | "xlsx";
    onConvertedFile: (
        file: File,
        context?: PdfImportContext,
        profile?: ProfileChoice,
    ) => void | Promise<void>;
    onChooseAnotherFile: () => void;
};

/** Keep mounted when switching PDF destinations to retain corrected draft pages. */
export function PdfToDocxWorkspace({
    file,
    destination = "docx",
    onConvertedFile,
    onChooseAnotherFile,
}: PdfToDocxWorkspaceProps) {
    const profiles = useProfileSetup();
    const [pageIndex, setPageIndex] = useState(0);
    const [editingCell, setEditingCell] = useState(false);
    const [automaticPatches, setAutomaticPatches] = useState<Record<number, AutoTextPatch[]>>({});
    const [reviewedCells, setReviewedCells] = useState<Record<number, string[]>>({});
    const [zoom, setZoom] = useState(100);
    const [showScan, setShowScan] = useState(true);
    const [scanShare, setScanShare] = useState(40);
    const panes = useRef<HTMLDivElement>(null);
    const scanViewport = useRef<HTMLDivElement>(null);
    const [selectedSource, setSelectedSource] = useState<OcrCell | null>(null);
    const [textMode, setTextMode] = useState<"auto" | "suggest" | "off">("auto");
    const textCheck = textMode !== "off";
    const autoCorrect = textMode === "auto";
    const [mobilePane, setMobilePane] = useState<"cells" | "scan">("cells");
    const [review, setReview] = useState<Review | null>(null);
    const [id, setId] = useState("");
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState<number | null>(null);
    const activeJob = useRef<JobAccepted | null>(null);
    const [error, setError] = useState("");
    const [documentNotice, setDocumentNotice] = useState("");
    const [loginRequired, setLoginRequired] = useState(false);
    const [loaded, setLoaded] = useState<Record<number, boolean>>({});
    const [scanFailed, setScanFailed] = useState<Record<number, boolean>>({});
    const [scanAttempt, setScanAttempt] = useState(0);
    const generation = useRef(0);
    const controller = useRef<AbortController | null>(null);
    useEffect(() => {
        const panel = scanViewport.current;
        const target = panel?.querySelector<SVGRectElement>("[data-source-region]");
        if (!panel || !target) return;
        const frame = requestAnimationFrame(() => {
            const rect = panel.getBoundingClientRect();
            const box = target.getBoundingClientRect();
            panel.scrollTop += box.top - rect.top - (panel.clientHeight - box.height) / 2;
            panel.scrollLeft += box.left - rect.left - (panel.clientWidth - box.width) / 2;
        });
        return () => cancelAnimationFrame(frame);
    }, [selectedSource, pageIndex, zoom, loaded, showScan]);
    useEffect(() => {
        generation.current++;
        controller.current?.abort();
        setReview(null);
        setPageIndex(0);
        setEditingCell(false);
        setReviewedCells({});
        setAutomaticPatches({});
        setTextMode("auto");
        setZoom(100);
        setShowScan(true);
        setId("");
        setLoaded({});
        setScanFailed({});
        setError("");
        setDocumentNotice("");
        setLoginRequired(false);
        setBusy(false);
        setProgress(null);
        activeJob.current = null;
        return () => {
            generation.current++;
            controller.current?.abort();
        };
    }, [file]);

    async function recognize() {
        const current = ++generation.current;
        const abort = new AbortController();
        controller.current = abort;
        setBusy(true);
        setReviewedCells({});
        setAutomaticPatches({});
        setError("");
        setLoginRequired(false);
        try {
            const form = new FormData();
            form.append("file", file);
            const response = await fetch("/api/pdf-to-docx", {
                method: "POST",
                body: form,
                signal: abort.signal,
            });
            const submitted = await parsePdfAccepted(response);
            if (generation.current !== current) {
                void cancelJob(submitted);
                return;
            }
            activeJob.current = submitted;
            setId(submitted.job_id);
            setProgress(0);
            await waitForJobCompletion(submitted, abort.signal, (status) => {
                if (generation.current === current) setProgress(status.progress);
            });
            const metadata = await fetch(`/api/pdf-to-docx/${submitted.job_id}`, {
                signal: abort.signal,
                cache: "no-store",
            });
            if (!metadata.ok) throw await pdfResponseFailure(metadata);
            const recognized = await metadata.json();
            if (generation.current === current) setReview(recognized);
        } catch (reason) {
            if (generation.current === current && !abort.signal.aborted) {
                setLoginRequired(reason instanceof PdfRequestError && reason.status === 401);
                setError(reason instanceof Error ? reason.message : "Ошибка распознавания.");
            }
        } finally {
            if (generation.current === current) {
                setBusy(false);
                activeJob.current = null;
                setProgress(null);
            }
        }
    }

    function updatePage(index: number, patch: Partial<Page>) {
        setDocumentNotice("");
        setReview((previous) =>
            previous
                ? {
                      ...previous,
                      pages: previous.pages.map((page, at) =>
                          at === index
                              ? {
                                    ...page,
                                    ...patch,
                                    ...(patch.blocks || patch.checked === false
                                        ? { acceptance: undefined }
                                        : {}),
                                }
                              : page,
                      ),
                  }
                : null,
        );
    }

    async function convert() {
        if (busy || editingCell || !review?.pages.every(pageAccepted)) return;
        const current = generation.current;
        setBusy(true);
        setError("");
        try {
            const response = await fetch(`/api/pdf-to-docx/${id}/${destination}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(
                    review && {
                        analysis_id: review.analysis_id,
                        source_sha256: review.source_sha256,
                        pages: review.pages.map((page) => ({
                            page: page.page,
                            raster_sha256: page.raster_sha256,
                            checked: page.checked,
                            blocks: page.blocks.map((block) =>
                                block.kind === "paragraph"
                                    ? { kind: block.kind, text: block.text }
                                    : {
                                          kind: block.kind,
                                          rows: block.rows,
                                          ...(block.merges ? { merges: block.merges } : {}),
                                      },
                            ),
                        })),
                    },
                ),
                signal: controller.current?.signal,
            });
            if (!response.ok) throw new Error("Проверьте все страницы и повторите создание Word.");
            const blob = await response.blob();
            if (destination === "xlsx") {
                const archive = await JSZip.loadAsync(blob);
                const workbook = await archive.file("recognized.xlsx")?.async("blob");
                const metadata = await archive.file("handoff.json")?.async("string");
                if (!workbook || !metadata) throw new Error("Некорректный комплект Excel.");
                const context = JSON.parse(metadata) as PdfImportContext;
                const digest = Array.from(
                    new Uint8Array(
                        await crypto.subtle.digest("SHA-256", await workbook.arrayBuffer()),
                    ),
                    (value) => value.toString(16).padStart(2, "0"),
                ).join("");
                if (
                    context.source_sha256 !== digest ||
                    context.money_review.source_sha256 !== digest ||
                    context.money_review.decisions.some((item) => item.decision !== "pending")
                )
                    throw new Error("Некорректная привязка подсказок Excel.");
                if (generation.current === current)
                    await onConvertedFile(
                        new File([workbook], "recognized.xlsx", {
                            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        }),
                        context,
                        profiles.applied ?? undefined,
                    );
            } else if (generation.current === current)
                await onConvertedFile(
                    new File([blob], `recognized.${destination}`, { type: blob.type }),
                    undefined,
                    profiles.applied ?? undefined,
                );
        } catch {
            if (generation.current === current)
                setError("Не удалось создать документ. Проверьте все страницы и повторите.");
        } finally {
            if (generation.current === current) setBusy(false);
        }
    }

    function pageAccepted(page: Page) {
        return (
            page.checked &&
            !scanFailed[page.page] &&
            (loaded[page.page] || (page.status === "ready" && page.acceptance === "document"))
        );
    }

    async function acceptDocument() {
        if (!review || busy || editingCell) return;
        const current = generation.current;
        const abort = new AbortController();
        controller.current?.abort();
        controller.current = abort;
        setBusy(true);
        setDocumentNotice("Принимаем OCR-текст документа…");
        let failures = 0;
        let skipped = 0;
        const patches: Record<number, AutoTextPatch[]> = { ...automaticPatches };
        const reviewed = { ...reviewedCells };
        try {
            const pages: Page[] = [];
            // Reuse the bounded per-page checker, sequentially; no second OCR or parser.
            for (const page of review.pages) {
                abort.signal.throwIfAborted();
                if (page.status !== "ready" || scanFailed[page.page]) {
                    pages.push(page);
                    continue;
                }
                let blocks = page.blocks;
                if (autoCorrect) {
                    try {
                        const result = await checkAutomaticPage(blocks, new Set(), abort.signal);
                        skipped += result.skipped;
                        blocks = applyAutoTextPatches(blocks, result.patches);
                        const history = new Map((patches[page.page] ?? []).map((p) => [p.key, p]));
                        for (const patch of result.patches)
                            history.set(patch.key, {
                                ...patch,
                                before: history.get(patch.key)?.before ?? patch.before,
                            });
                        patches[page.page] = [...history.values()];
                    } catch {
                        abort.signal.throwIfAborted();
                        failures++;
                    }
                }
                reviewed[page.page] = reviewCells(blocks).map((cell) => cell.key);
                pages.push({ ...page, blocks, checked: true, acceptance: "document" });
            }
            if (current !== generation.current) return;
            setAutomaticPatches(patches);
            setReviewedCells(reviewed);
            setReview({ ...review, pages });
            const remaining = pages.filter((page) => !pageAccepted(page));
            const first = pages.findIndex((page) => !pageAccepted(page));
            if (first >= 0) setPageIndex(first);
            setDocumentNotice(
                `OCR-текст принят. Маски ещё не подтверждены.${remaining.length ? ` Требуют ручной проверки: ${remaining.length} стр.` : " Можно перейти к проверке маскировки."}` +
                    (failures || skipped
                        ? " Проверка орфографии выполнена не полностью; сохранён доступный текст."
                        : ""),
            );
        } catch {
            if (current === generation.current)
                setDocumentNotice("Принятие текста отменено. Решения не изменены.");
        } finally {
            if (current === generation.current) setBusy(false);
        }
    }

    if (profiles.open)
        return (
            <ProfileScreen
                fileName={file.name}
                format={destination}
                initialChoice={profiles.draft}
                hasReview={review !== null}
                onDraft={profiles.setDraft}
                onBack={() => profiles.setOpen(false)}
                onAnalyze={(choice) => {
                    profiles.apply(choice);
                    if (!review) void recognize();
                }}
            />
        );

    const page = review?.pages[pageIndex];
    const checkedCount = review?.pages.filter((p) => p.checked).length ?? 0;
    const conversionLimit = `${destination === "xlsx" ? "Excel сохраняет точный текст, ведущие нули и распознанные объединения; формулы не создаются. Числа без валюты могут потребовать ручного назначения суммы." : "OCR не восстанавливает точное оформление скана."} При ошибке структуры не подтверждайте страницу.`;
    function resizePanes(clientX: number) {
        const bounds = panes.current?.getBoundingClientRect();
        if (bounds)
            setScanShare(
                Math.min(70, Math.max(30, ((clientX - bounds.left) / bounds.width) * 100)),
            );
    }
    return (
        <section
            className="mx-auto flex min-h-0 w-full max-w-[100rem] min-w-0 flex-1 flex-col gap-2 overflow-hidden p-3"
            aria-label={destination === "xlsx" ? "PDF в Excel" : "PDF в Word"}
        >
            <Card className="shrink-0 p-3">
                <Card.Header className="flex-row flex-wrap items-center justify-between gap-2 p-0">
                    <div className="min-w-0">
                        <Card.Title>PDF → {destination === "xlsx" ? "Excel" : "Word"}</Card.Title>
                        <Card.Description className="hidden min-[40rem]:block">
                            Исправьте ячейки OCR, затем перейдите к проверке маскировки. Ключи
                            восстановят новый документ, не исходный скан.
                        </Card.Description>
                    </div>
                    <div className="flex flex-wrap gap-1">
                        <Button
                            size="sm"
                            variant="tertiary"
                            isDisabled={busy || editingCell}
                            onPress={() => profiles.setOpen(true)}
                        >
                            Изменить профиль
                        </Button>
                        <Button
                            size="sm"
                            variant="ghost"
                            onPress={() => {
                                if (activeJob.current) void cancelJob(activeJob.current);
                                onChooseAnotherFile();
                            }}
                        >
                            Выбрать другой PDF
                        </Button>
                        {!review && (
                            <Button size="sm" isDisabled={busy} onPress={recognize}>
                                Распознать PDF
                            </Button>
                        )}
                    </div>
                </Card.Header>
            </Card>
            {(busy || review) && (
                <ProcessingProgress
                    stages={scanStages}
                    step={review ? (busy ? 3 : 2) : progress ? 1 : 0}
                    label={
                        review
                            ? busy
                                ? "Формируем документ"
                                : "Проверьте распознанные данные"
                            : "Распознаём PDF"
                    }
                    value={progress || undefined}
                    working={busy}
                    state={review && !busy ? "review" : "active"}
                />
            )}
            {busy && activeJob.current && (
                <Button
                    size="sm"
                    variant="tertiary"
                    onPress={async () => {
                        const job = activeJob.current;
                        if (!job) return;
                        await cancelJob(job);
                        controller.current?.abort();
                        generation.current++;
                        activeJob.current = null;
                        setBusy(false);
                        setProgress(null);
                        setError("Запрошена отмена распознавания.");
                    }}
                >
                    Отменить распознавание
                </Button>
            )}
            {error && (
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <p role="alert" className="text-danger min-w-0 flex-1 text-sm">
                        {error}
                    </p>
                    {loginRequired && (
                        <Button
                            size="sm"
                            variant="tertiary"
                            onPress={() => window.open("/login", "_blank", "noopener,noreferrer")}
                        >
                            Войти заново
                        </Button>
                    )}
                </div>
            )}
            {page && review && (
                <>
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                            <Button
                                size="sm"
                                variant="tertiary"
                                className="hidden lg:inline-flex"
                                onPress={() => {
                                    setShowScan(!showScan);
                                    setMobilePane("cells");
                                }}
                            >
                                {showScan ? "Скрыть скан" : "Показать скан"}
                            </Button>
                            <Button
                                size="sm"
                                variant="tertiary"
                                isDisabled={busy || editingCell || pageIndex === 0}
                                onPress={() => setPageIndex(pageIndex - 1)}
                            >
                                Предыдущая
                            </Button>
                            <span>
                                Страница {page.page} / {review.pages.length}
                            </span>
                            <Button
                                size="sm"
                                variant="tertiary"
                                isDisabled={
                                    busy || editingCell || pageIndex + 1 === review.pages.length
                                }
                                onPress={() => setPageIndex(pageIndex + 1)}
                            >
                                Следующая
                            </Button>
                        </div>
                        <div
                            className={`${mobilePane === "scan" ? "flex" : "hidden lg:flex"} flex-wrap items-center gap-2`}
                        >
                            <Button
                                size="sm"
                                variant="ghost"
                                aria-label="Уменьшить скан"
                                isDisabled={zoom <= 50}
                                onPress={() => setZoom(Math.max(50, zoom - 25))}
                            >
                                −
                            </Button>
                            <span>{zoom}%</span>
                            <Button
                                size="sm"
                                variant="ghost"
                                aria-label="Увеличить скан"
                                isDisabled={zoom >= 300}
                                onPress={() => setZoom(Math.min(300, zoom + 25))}
                            >
                                +
                            </Button>
                            <span className="text-muted">
                                Принято страниц: {checkedCount} / {review.pages.length}
                            </span>
                        </div>
                        <div className="flex shrink-0 gap-1 lg:hidden">
                            <Button
                                size="sm"
                                variant={mobilePane === "cells" ? "secondary" : "ghost"}
                                aria-pressed={mobilePane === "cells"}
                                onPress={() => setMobilePane("cells")}
                            >
                                Ячейки
                            </Button>
                            <Button
                                size="sm"
                                variant={mobilePane === "scan" ? "secondary" : "ghost"}
                                aria-pressed={mobilePane === "scan"}
                                onPress={() => {
                                    setShowScan(true);
                                    setMobilePane("scan");
                                }}
                            >
                                Скан
                            </Button>
                        </div>
                    </div>
                    <div
                        ref={panes}
                        style={
                            {
                                "--scan-share": `${scanShare}fr`,
                                "--editor-share": `${100 - scanShare}fr`,
                            } as React.CSSProperties
                        }
                        className={
                            showScan
                                ? "grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(0,var(--scan-share))_0.75rem_minmax(0,var(--editor-share))]"
                                : "grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)]"
                        }
                    >
                        <Card
                            className={
                                showScan
                                    ? `min-h-0 min-w-0 gap-0 overflow-hidden p-0 ${mobilePane === "scan" ? "flex" : "hidden lg:flex"}`
                                    : "hidden"
                            }
                        >
                            <Card.Content
                                ref={scanViewport}
                                className="min-h-0 flex-1 overflow-auto p-2"
                                aria-label="Исходный скан"
                            >
                                <div className="relative shrink-0" style={{ width: `${zoom}%` }}>
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                        alt={`Скан страницы ${page.page}`}
                                        src={`/api/pdf-to-docx/${id}/pages/${page.page}?attempt=${scanAttempt}`}
                                        onError={() => {
                                            setLoaded((previous) => ({
                                                ...previous,
                                                [page.page]: false,
                                            }));
                                            setScanFailed((previous) => ({
                                                ...previous,
                                                [page.page]: true,
                                            }));
                                        }}
                                        onLoad={(event) => {
                                            setScanFailed((previous) => ({
                                                ...previous,
                                                [page.page]: false,
                                            }));
                                            setLoaded((previous) => ({
                                                ...previous,
                                                [page.page]: true,
                                            }));
                                            const box = page.blocks.find(
                                                (block) => block.kind === "table",
                                            )?.source_box;
                                            const image = event.currentTarget;
                                            const frame = scanViewport.current;
                                            if (box && frame)
                                                frame.scrollTop = Math.max(
                                                    0,
                                                    (((box[1] + box[3]) / 2) * image.clientWidth) /
                                                        image.naturalWidth -
                                                        frame.clientHeight / 2,
                                                );
                                        }}
                                        className="h-auto max-w-none shrink-0"
                                        style={{ width: "100%" }}
                                    />
                                    {selectedSource?.sourceBox && page.width && page.height && (
                                        <svg
                                            aria-label={`Источник ячейки ${selectedSource.address} на скане`}
                                            className="pointer-events-none absolute inset-0 h-full w-full"
                                            viewBox={`0 0 ${page.width} ${page.height}`}
                                        >
                                            <rect
                                                data-source-region
                                                x={selectedSource.sourceBox[0]}
                                                y={selectedSource.sourceBox[1]}
                                                width={
                                                    selectedSource.sourceBox[2] -
                                                    selectedSource.sourceBox[0]
                                                }
                                                height={
                                                    selectedSource.sourceBox[3] -
                                                    selectedSource.sourceBox[1]
                                                }
                                                fill="var(--accent)"
                                                fillOpacity={0.12}
                                                stroke="var(--accent)"
                                                strokeWidth={2}
                                                vectorEffect="non-scaling-stroke"
                                            />
                                        </svg>
                                    )}
                                </div>
                            </Card.Content>
                        </Card>
                        {showScan && (
                            <div
                                role="separator"
                                aria-label="Ширина скана и редактора"
                                aria-orientation="vertical"
                                aria-valuemin={30}
                                aria-valuemax={70}
                                aria-valuenow={Math.round(scanShare)}
                                aria-valuetext={`Скан ${Math.round(scanShare)}%, редактор ${Math.round(100 - scanShare)}%`}
                                tabIndex={0}
                                className="group hidden cursor-col-resize touch-none items-center justify-center outline-none lg:flex"
                                onPointerDown={(event) => {
                                    if (event.button !== 0) return;
                                    event.currentTarget.setPointerCapture(event.pointerId);
                                    event.currentTarget.focus();
                                    event.preventDefault();
                                }}
                                onPointerMove={(event) => {
                                    if (event.currentTarget.hasPointerCapture(event.pointerId))
                                        resizePanes(event.clientX);
                                }}
                                onPointerUp={(event) => {
                                    if (event.currentTarget.hasPointerCapture(event.pointerId))
                                        event.currentTarget.releasePointerCapture(event.pointerId);
                                }}
                                onKeyDown={(event) => {
                                    if (
                                        !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                                            event.key,
                                        )
                                    )
                                        return;
                                    event.preventDefault();
                                    setScanShare((value) =>
                                        event.key === "Home"
                                            ? 30
                                            : event.key === "End"
                                              ? 70
                                              : Math.min(
                                                    70,
                                                    Math.max(
                                                        30,
                                                        value +
                                                            (event.key === "ArrowLeft" ? -2 : 2),
                                                    ),
                                                ),
                                    );
                                }}
                            >
                                <span
                                    aria-hidden
                                    className="bg-default group-hover:bg-muted group-focus-visible:bg-accent h-16 w-1 rounded-full"
                                />
                            </div>
                        )}
                        <Card
                            className={`min-h-0 min-w-0 gap-0 overflow-hidden p-0 ${mobilePane === "cells" ? "flex" : "hidden lg:flex"}`}
                        >
                            <Card.Header className="min-w-0 shrink-0 gap-1 px-3 py-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <Card.Title>
                                        <span className="min-[40rem]:hidden">
                                            Страница {page.page}
                                        </span>
                                        <span className="hidden min-[40rem]:inline">
                                            Распознанный лист · страница {page.page}
                                        </span>
                                    </Card.Title>
                                    <Dropdown>
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            isDisabled={busy}
                                            aria-label="Режим исправления текста"
                                        >
                                            Текст:{" "}
                                            {textMode === "auto"
                                                ? "автоматически"
                                                : textMode === "suggest"
                                                  ? "подсказки"
                                                  : "без проверки"}
                                        </Button>
                                        <Dropdown.Popover>
                                            <Dropdown.Menu
                                                aria-label="Исправление OCR-текста"
                                                selectedKeys={new Set([textMode])}
                                                selectionMode="single"
                                                onSelectionChange={(keys) => {
                                                    if (keys === "all") return;
                                                    const [key] = keys;
                                                    if (
                                                        key === "auto" ||
                                                        key === "suggest" ||
                                                        key === "off"
                                                    )
                                                        setTextMode(key);
                                                }}
                                            >
                                                <Dropdown.Item id="auto" textValue="Автоматически">
                                                    <Dropdown.ItemIndicator />
                                                    Автоматически
                                                </Dropdown.Item>
                                                <Dropdown.Item
                                                    id="suggest"
                                                    textValue="Только подсказки"
                                                >
                                                    <Dropdown.ItemIndicator />
                                                    Только подсказки
                                                </Dropdown.Item>
                                                <Dropdown.Item id="off" textValue="Без проверки">
                                                    <Dropdown.ItemIndicator />
                                                    Без проверки
                                                </Dropdown.Item>
                                            </Dropdown.Menu>
                                        </Dropdown.Popover>
                                    </Dropdown>
                                </div>
                                {!textCheck && (
                                    <p className="text-muted text-xs">
                                        Проверка текста отключена. Для включения выберите
                                        «Автоматически» или «Только подсказки» в меню «Текст».
                                    </p>
                                )}
                                {page.status !== "ready" && (
                                    <p role="alert" className="text-warning text-xs">
                                        Ошибка OCR: исправьте содержимое по скану и завершите ручную
                                        проверку.
                                    </p>
                                )}
                                {page.warnings.map((w) => (
                                    <p role="note" className="text-muted text-xs" key={w}>
                                        {w}
                                    </p>
                                ))}
                            </Card.Header>
                            <Card.Content className="flex min-h-0 flex-1 flex-col px-3 pt-0 pb-3">
                                <OcrPageEditor
                                    key={`${id}:${page.page}`}
                                    page={page.page}
                                    blocks={page.blocks}
                                    busy={busy}
                                    reviewed={reviewedCells[page.page] ?? []}
                                    onReviewedChange={(keys) =>
                                        setReviewedCells((previous) => ({
                                            ...previous,
                                            [page.page]: keys,
                                        }))
                                    }
                                    onEditingChange={setEditingCell}
                                    onSelectionChange={setSelectedSource}
                                    spellingEnabled={textCheck}
                                    autoCorrect={autoCorrect}
                                    automaticPage={destination === "xlsx" && autoCorrect}
                                    autoPatches={automaticPatches[page.page] ?? []}
                                    onAutoPatchesChange={(patches) =>
                                        setAutomaticPatches((previous) => ({
                                            ...previous,
                                            [page.page]: patches,
                                        }))
                                    }
                                    sourceWords={page.words}
                                    onChange={(blocks) =>
                                        updatePage(pageIndex, { blocks, checked: false })
                                    }
                                />
                            </Card.Content>
                        </Card>
                    </div>
                    <Card className="shrink-0 p-3" data-testid="ocr-page-confirmation">
                        <Card.Content className="flex flex-none flex-row flex-wrap items-center justify-between gap-1 p-0 min-[40rem]:gap-2">
                            <div className="min-w-0 flex-1 basis-72">
                                <Checkbox
                                    isSelected={!!page.checked}
                                    isDisabled={busy || editingCell || !loaded[page.page]}
                                    onChange={(checked) =>
                                        updatePage(pageIndex, { checked, acceptance: undefined })
                                    }
                                >
                                    <Checkbox.Content>
                                        <Checkbox.Control className="shrink-0">
                                            <Checkbox.Indicator />
                                        </Checkbox.Control>
                                        <Label className="min-w-0 text-sm whitespace-normal">
                                            <span className="hidden min-[40rem]:inline">
                                                {page.acceptance === "document"
                                                    ? "OCR-текст страницы принят общим действием"
                                                    : "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов"}
                                            </span>
                                            <span className="min-[40rem]:hidden">
                                                {page.acceptance === "document"
                                                    ? "OCR-текст страницы принят"
                                                    : "Сверил текст страницы со сканом"}
                                            </span>
                                        </Label>
                                    </Checkbox.Content>
                                </Checkbox>
                                {scanFailed[page.page] ? (
                                    <div className="flex flex-wrap items-center gap-1 text-xs">
                                        <span role="alert" className="text-danger">
                                            Скан страницы не загрузился. Подтверждение недоступно.
                                        </span>
                                        <Button
                                            size="sm"
                                            variant="tertiary"
                                            onPress={() => {
                                                setScanFailed((previous) => ({
                                                    ...previous,
                                                    [page.page]: false,
                                                }));
                                                setScanAttempt((attempt) => attempt + 1);
                                            }}
                                        >
                                            Повторить загрузку скана
                                        </Button>
                                    </div>
                                ) : (
                                    !loaded[page.page] && (
                                        <p role="status" className="text-muted text-xs">
                                            Загружаем скан страницы… Подтверждение станет доступно
                                            после загрузки.
                                        </p>
                                    )
                                )}
                                <p className="text-muted mt-1 hidden text-xs min-[40rem]:block">
                                    {conversionLimit}
                                </p>
                                <details className="text-muted mt-1 text-xs min-[40rem]:hidden">
                                    <summary className="cursor-pointer">Ограничения OCR</summary>
                                    <p>{conversionLimit}</p>
                                </details>
                            </div>
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    aria-label="Принять распознанный текст всего документа"
                                    className="h-auto min-h-9 min-w-0 py-2 whitespace-normal"
                                    isDisabled={
                                        busy || editingCell || review.pages.every(pageAccepted)
                                    }
                                    onPress={acceptDocument}
                                >
                                    <span className="hidden min-[40rem]:inline">
                                        Принять распознанный текст всего документа
                                    </span>
                                    <span className="min-[40rem]:hidden">Принять весь текст</span>
                                </Button>
                                <Button
                                    size="sm"
                                    aria-label={`Создать ${destination === "xlsx" ? "Excel" : "Word"} и перейти к проверке маскировки`}
                                    className="h-auto min-h-9 min-w-0 py-2 whitespace-normal"
                                    isDisabled={
                                        busy || editingCell || !review.pages.every(pageAccepted)
                                    }
                                    onPress={convert}
                                >
                                    <span className="hidden min-[40rem]:inline">
                                        Создать {destination === "xlsx" ? "Excel" : "Word"} и
                                        перейти к проверке маскировки
                                    </span>
                                    <span className="min-[40rem]:hidden">К маскированию</span>
                                </Button>
                            </div>
                            <div className="text-muted w-full text-xs" role="status">
                                {documentNotice || (
                                    <>
                                        <span className="hidden min-[40rem]:inline">{`Осталось принять страниц: ${review.pages.filter((p) => !pageAccepted(p)).length} из ${review.pages.length}. Принятие текста не принимает маски.`}</span>
                                        <span className="min-[40rem]:hidden">{`Осталось страниц: ${review.pages.filter((p) => !pageAccepted(p)).length} / ${review.pages.length}.`}</span>
                                    </>
                                )}
                                {!busy && review.pages.some((p) => !pageAccepted(p)) && (
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 min-h-7 px-2 text-xs"
                                        isDisabled={editingCell}
                                        onPress={() =>
                                            setPageIndex(
                                                review.pages.findIndex((p) => !pageAccepted(p)),
                                            )
                                        }
                                    >
                                        К непроверенной странице
                                    </Button>
                                )}
                            </div>
                        </Card.Content>
                    </Card>
                </>
            )}
        </section>
    );
}
