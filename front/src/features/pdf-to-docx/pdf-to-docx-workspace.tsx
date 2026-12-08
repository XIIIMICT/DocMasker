"use client";

import { Button, Card, Checkbox, Label, ProgressBar, TextArea } from "@heroui/react";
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

type Block = { kind: "paragraph"; text: string } | { kind: "table"; rows: string[][] };
type Page = {
    page: number;
    raster_sha256: string;
    status: string;
    warnings: string[];
    blocks: Block[];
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
    const [review, setReview] = useState<Review | null>(null);
    const [id, setId] = useState("");
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState<number | null>(null);
    const activeJob = useRef<JobAccepted | null>(null);
    const [error, setError] = useState("");
    const [loaded, setLoaded] = useState<Record<number, boolean>>({});
    const generation = useRef(0);
    const controller = useRef<AbortController | null>(null);
    useEffect(() => {
        generation.current++;
        controller.current?.abort();
        setReview(null);
        setId("");
        setLoaded({});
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
        setError("");
        try {
            const form = new FormData();
            form.append("file", file);
            const response = await fetch("/api/pdf-to-docx", {
                method: "POST",
                body: form,
                signal: abort.signal,
            });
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
                setError("Не удалось создать Word. Проверьте все страницы и повторите.");
        } finally {
            if (generation.current === current) setBusy(false);
        }
    }

    if (profiles.open)
        return (
            <ProfileScreen
                fileName={file.name}
                format="pdf"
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

    return (
        <section
            className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4"
            aria-label={destination === "xlsx" ? "PDF в Excel" : "PDF в Word"}
        >
            <Card>
                <Card.Header>
                    <Card.Title>PDF → {destination === "xlsx" ? "Excel" : "Word"}</Card.Title>
                    <Card.Description>
                        Сначала исправьте распознанный текст, затем проверьте предложения маскировки
                        в обычном режиме {destination === "xlsx" ? "Excel" : "Word"}.
                    </Card.Description>
                </Card.Header>
                <Card.Content className="space-y-2">
                    <p>
                        Ключи YAML восстановят распознанный и исправленный текст нового{" "}
                        {destination === "xlsx" ? "Excel" : "Word"}, а не исходный скан или точную
                        вёрстку PDF. Исходный PDF не изменяется.
                    </p>
                    <p>
                        До 25 МиБ, 40 страниц. Только локальное OCR. Изображения, подписи и сложное
                        оформление не переносятся.
                    </p>
                </Card.Content>
                <Card.Footer>
                    <Button
                        variant="tertiary"
                        onPress={() => {
                            if (activeJob.current) void cancelJob(activeJob.current);
                            onChooseAnotherFile();
                        }}
                    >
                        Выбрать другой PDF
                    </Button>
                    {!review && (
                        <Button isDisabled={busy} onPress={recognize}>
                            Распознать PDF
                        </Button>
                    )}
                </Card.Footer>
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
            {destination === "xlsx" && (
                <p role="note">
                    Excel: все значения сохраняются как текст. Ведущие нули сохранены, формулы не
                    создаются. Для однозначных целых цен под поддерживаемыми заголовками передаются
                    только подсказки на проверку — подтвердите каждую при выборе сумм в Excel.
                    Остальные числа без валюты в текстовой ячейке назначайте вручную. Масштаб,
                    разделители и сложные таблицы требуют ручной проверки.
                </p>
            )}
            {error && <p role="alert">{error}</p>}
            {review?.pages.map((page, index) => (
                <Card key={page.page}>
                    <Card.Header>
                        <Card.Title>
                            Страница {page.page}
                            {page.status !== "ready"
                                ? " — не проверена: ошибка OCR"
                                : " — проверьте текст"}
                        </Card.Title>
                    </Card.Header>
                    <Card.Content className="grid gap-4 md:grid-cols-2">
                        <div>
                            {/* Canonical scan is the only visual source; no hidden PDF text. */}
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                                alt={`Скан страницы ${page.page}`}
                                src={`/api/pdf-to-docx/${id}/pages/${page.page}`}
                                onLoad={() =>
                                    setLoaded((previous) => ({ ...previous, [page.page]: true }))
                                }
                                className="h-auto w-full"
                            />
                        </div>
                        <div className="flex min-w-0 flex-col gap-3">
                            {page.warnings.map((warning) => (
                                <p key={warning} role="note">
                                    {warning}
                                </p>
                            ))}
                            {(page.blocks.length
                                ? page.blocks
                                : [{ kind: "paragraph" as const, text: "" }]
                            ).map((block, blockIndex) =>
                                block.kind === "paragraph" ? (
                                    <TextArea
                                        key={blockIndex}
                                        aria-label={`Страница ${page.page}, текст ${blockIndex + 1}`}
                                        className="min-h-24 w-full"
                                        value={block.text}
                                        disabled={busy}
                                        onChange={(event) => {
                                            const blocks = page.blocks.length
                                                ? [...page.blocks]
                                                : [block];
                                            blocks[blockIndex] = {
                                                ...block,
                                                text: event.target.value,
                                            };
                                            updatePage(index, { blocks, checked: false });
                                        }}
                                    />
                                ) : (
                                    <div key={blockIndex} className="overflow-x-auto">
                                        <table>
                                            <tbody>
                                                {block.rows.map((row, rowIndex) => (
                                                    <tr key={rowIndex}>
                                                        {row.map((cell, colIndex) => (
                                                            <td key={colIndex}>
                                                                <TextArea
                                                                    aria-label={`Страница ${page.page}, строка ${rowIndex + 1}, столбец ${colIndex + 1}`}
                                                                    value={cell}
                                                                    disabled={busy}
                                                                    onChange={(event) => {
                                                                        const blocks = [
                                                                            ...page.blocks,
                                                                        ];
                                                                        const rows = block.rows.map(
                                                                            (r) => [...r],
                                                                        );
                                                                        rows[rowIndex][colIndex] =
                                                                            event.target.value;
                                                                        blocks[blockIndex] = {
                                                                            ...block,
                                                                            rows,
                                                                        };
                                                                        updatePage(index, {
                                                                            blocks,
                                                                            checked: false,
                                                                        });
                                                                    }}
                                                                />
                                                            </td>
                                                        ))}
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                ),
                            )}
                            <Checkbox
                                isSelected={!!page.checked}
                                isDisabled={busy || !loaded[page.page]}
                                onChange={(checked) => updatePage(index, { checked })}
                            >
                                <Checkbox.Content>
                                    <Checkbox.Control className="shrink-0">
                                        <Checkbox.Indicator />
                                    </Checkbox.Control>
                                    <Label className="min-w-0 whitespace-normal">
                                        Сверил всю страницу со сканом, исправил текст и проверил
                                        порядок чисел и столбцов
                                    </Label>
                                </Checkbox.Content>
                            </Checkbox>
                        </div>
                    </Card.Content>
                </Card>
            ))}
            {review && (
                <Button
                    className="h-auto min-h-9 w-full min-w-0 py-2 whitespace-normal"
                    isDisabled={
                        busy || !review.pages.every((page) => page.checked && loaded[page.page])
                    }
                    onPress={convert}
                >
                    Создать {destination === "xlsx" ? "Excel" : "Word"} и перейти к проверке
                    маскировки
                </Button>
            )}
        </section>
    );
}
