"use client";

import { Button, Card, Checkbox, Label, ProgressBar } from "@heroui/react";
import JSZip from "jszip";
import { useEffect, useRef, useState } from "react";

import type { ProfileChoice } from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import { useProfileSetup } from "@/features/masking-profiles/use-profile-setup";
import type { MoneyItem } from "@/features/masking/xlsx-money-review";
import { cancelJob, waitForJobCompletion, type JobAccepted } from "@/shared/api/jobs";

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

import { OcrPageEditor, type OcrBlock } from "./ocr-page-editor";
type Page = {
    page: number;
    raster_sha256: string;
    status: string;
    warnings: string[];
    blocks: OcrBlock[];
    checked?: boolean;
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
    const [reviewedCells, setReviewedCells] = useState<Record<number, string[]>>({});
    const [zoom, setZoom] = useState(100);
    const [showScan, setShowScan] = useState(true);
    const [scanShare, setScanShare] = useState(40);
    const panes = useRef<HTMLDivElement>(null);
    const [mobilePane, setMobilePane] = useState<"cells" | "scan">("cells");
    const [review, setReview] = useState<Review | null>(null);
    const [id, setId] = useState("");
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState<number | null>(null);
    const activeJob = useRef<JobAccepted | null>(null);
    const [error, setError] = useState("");
    const [loaded, setLoaded] = useState<Record<number, boolean>>({});
    const [scanFailed, setScanFailed] = useState<Record<number, boolean>>({});
    const [scanAttempt, setScanAttempt] = useState(0);
    const generation = useRef(0);
    const controller = useRef<AbortController | null>(null);
    useEffect(() => {
        generation.current++;
        controller.current?.abort();
        setReview(null);
        setPageIndex(0);
        setEditingCell(false);
        setReviewedCells({});
        setZoom(100);
        setShowScan(true);
        setId("");
        setLoaded({});
        setScanFailed({});
        setError("");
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
        setError("");
        try {
            const form = new FormData();
            form.append("file", file);
            const response = await fetch("/api/pdf-to-docx", {
                method: "POST",
                body: form,
                signal: abort.signal,
            });
            if (response.status === 429)
                throw new Error("Другой PDF ещё обрабатывается. Дождитесь завершения и повторите.");
            if (!response.ok)
                throw new Error("Не удалось начать распознавание. Проверьте PDF и повторите.");
            const submitted = (await response.json()) as JobAccepted;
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
            if (!metadata.ok) throw new Error("Предпросмотр недоступен. Повторите распознавание.");
            const recognized = await metadata.json();
            if (generation.current === current) setReview(recognized);
        } catch (reason) {
            if (generation.current === current && !abort.signal.aborted)
                setError(reason instanceof Error ? reason.message : "Ошибка распознавания.");
        } finally {
            if (generation.current === current) {
                setBusy(false);
                activeJob.current = null;
                setProgress(null);
            }
        }
    }

    function updatePage(index: number, patch: Partial<Page>) {
        setReview((previous) =>
            previous
                ? {
                      ...previous,
                      pages: previous.pages.map((page, at) =>
                          at === index ? { ...page, ...patch } : page,
                      ),
                  }
                : null,
        );
    }

    async function convert() {
        const current = generation.current;
        setBusy(true);
        setError("");
        try {
            const response = await fetch(`/api/pdf-to-docx/${id}/${destination}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(review),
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
            className="mx-auto flex min-h-0 w-full max-w-[100rem] flex-1 flex-col gap-2 overflow-hidden p-3"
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
            {busy && (
                <ProgressBar value={progress ?? undefined} isIndeterminate={progress === null}>
                    <Label>Обработка документа…</Label>
                    <ProgressBar.Track>
                        <ProgressBar.Fill />
                    </ProgressBar.Track>
                </ProgressBar>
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
                <p role="alert" className="text-danger text-sm">
                    {error}
                </p>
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
                                Проверено страниц: {checkedCount} / {review.pages.length}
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
                                className="min-h-0 flex-1 overflow-auto p-2"
                                aria-label="Исходный скан"
                            >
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
                                        const frame = image.parentElement;
                                        if (box && frame)
                                            frame.scrollTop = Math.max(
                                                0,
                                                (((box[1] + box[3]) / 2) * image.clientWidth) /
                                                    image.naturalWidth -
                                                    frame.clientHeight / 2,
                                            );
                                    }}
                                    className="h-auto max-w-none shrink-0"
                                    style={{ width: `${zoom}%` }}
                                />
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
                            <Card.Header className="shrink-0 gap-1 px-3 py-2">
                                <Card.Title>Распознанный лист · страница {page.page}</Card.Title>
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
                                    onChange={(blocks) =>
                                        updatePage(pageIndex, { blocks, checked: false })
                                    }
                                />
                            </Card.Content>
                        </Card>
                    </div>
                    <Card className="shrink-0 p-3" data-testid="ocr-page-confirmation">
                        <Card.Content className="flex flex-none flex-row flex-wrap items-center justify-between gap-2 p-0">
                            <div className="min-w-0 flex-1 basis-72">
                                <Checkbox
                                    isSelected={!!page.checked}
                                    isDisabled={busy || editingCell || !loaded[page.page]}
                                    onChange={(checked) => updatePage(pageIndex, { checked })}
                                >
                                    <Checkbox.Content>
                                        <Checkbox.Control className="shrink-0">
                                            <Checkbox.Indicator />
                                        </Checkbox.Control>
                                        <Label className="min-w-0 text-sm whitespace-normal">
                                            Сверил всю страницу со сканом, исправил текст и проверил
                                            порядок чисел и столбцов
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
                            <Button
                                size="sm"
                                className="h-auto min-h-9 min-w-0 py-2 whitespace-normal"
                                isDisabled={
                                    busy ||
                                    editingCell ||
                                    !review.pages.every((p) => p.checked && loaded[p.page])
                                }
                                onPress={convert}
                            >
                                Создать {destination === "xlsx" ? "Excel" : "Word"} и перейти к
                                проверке маскировки
                            </Button>
                        </Card.Content>
                    </Card>
                </>
            )}
        </section>
    );
}
