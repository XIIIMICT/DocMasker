"use client";

import { AlertDialog, Card, Checkbox, Chip, Spinner, Table } from "@heroui/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { openReviewEmail } from "@/features/masking/review-email";
import { downloadArtifact, downloadUrl } from "@/features/protection/download";
import { Button } from "@/shared/ui/button";
import { DocxViewer } from "@/shared/ui/docx-viewer";
import { Download, MailOut, Page, Printer } from "@/shared/ui/icons";

import {
    downloadOffice,
    jsonRequest,
    officeRequest,
    statusLabel,
    type OfficeDocument,
} from "./api";
import type { Batch } from "./batch-workspace";
import { printOfficeResult } from "./print-result";
import { ResultWorkbook } from "./result-workbook";

export type CurrentPdf = {
    filename: string;
    previewUrl?: string;
    status: "ready" | "processing" | "confirmed" | "error";
    open: () => void;
    remove: () => void;
    jobIds: readonly string[];
    edit?: () => void;
    details?: ReactNode;
    download?: () => void;
    downloadKeys?: () => Promise<void>;
    downloadArchive?: (encryptZip?: boolean) => Promise<void>;
};

type CurrentDraft = {
    result?: { blob: Blob; name: string } | null;
    id: string;
    filename: string;
    kind: string;
    open: () => void;
    remove: () => void;
};

type SessionJob = {
    id: string;
    filename: string;
    kind: string;
    status: string;
    expires_at: number | null;
    bytes: number;
};

type SessionRow = {
    id: string;
    filename: string;
    kind: string;
    state?: string;
    status?: string;
    deadline: string;
    bytes?: number;
    remove: () => Promise<boolean>;
};

const analysisKinds = new Set(["review_pdf", "review_pdf_docx", "review_docx", "review_xlsx"]);

function jobLabel(job: SessionJob) {
    if (job.kind === "restore_pdf") return "Восстановление PDF";
    if (job.kind === "restore_original" || job.kind === "unmask_file") return "Демаскировка";
    if (job.kind.startsWith("review_")) return "Анализ документа";
    return "Маскировка";
}

async function removeRetained(path: string) {
    const response = await fetch(path, { method: "DELETE", cache: "no-store" });
    const payload = (await response.json()) as { deletion_pending?: boolean; code?: string };
    if (
        response.status === 404 &&
        ["job_not_found", "office_not_found"].includes(payload.code ?? "")
    ) {
        return false;
    }
    if (!response.ok || typeof payload.deletion_pending !== "boolean") {
        throw new Error("Не удалось удалить документ.");
    }
    return payload.deletion_pending;
}

const removeJob = (id: string) => removeRetained(`/api/jobs/${id}/artifacts`);

function remaining(expires: string, now: number) {
    const minutes = Math.ceil(Math.max(0, Date.parse(expires) - now) / 60000);
    const hours = Math.floor(minutes / 60);
    return hours ? `${hours} ч ${minutes % 60} мин` : `${minutes} мин`;
}

const storageSize = new Intl.NumberFormat("ru", { maximumFractionDigits: 1 });
function formatBytes(bytes: number) {
    if (bytes >= 1024 ** 2) return `${storageSize.format(bytes / 1024 ** 2)} МиБ`;
    return `${storageSize.format(bytes / 1024)} КиБ`;
}

function formatLabel(kind: string) {
    if (kind === "xlsm") return "XLSM → XLSX без VBA";
    if (kind === "rtf") return "RTF → DOCX";
    return kind.toUpperCase();
}

function ResultStatus({ state }: { state: string }) {
    const color =
        state === "confirmed"
            ? "success"
            : state === "ready"
              ? "warning"
              : state === "error"
                ? "danger"
                : "default";
    return (
        <Chip color={color} variant="soft" size="sm" className="whitespace-nowrap">
            {state === "ready" ? "Нужна проверка" : (statusLabel[state] ?? "Недоступен")}
        </Chip>
    );
}

function SelectionBox({
    label,
    selected,
    partial,
    onChange,
}: {
    label: string;
    selected: boolean;
    partial?: boolean;
    onChange: (next: boolean) => void;
}) {
    return (
        <Checkbox
            slot={null}
            aria-label={label}
            isSelected={selected}
            isIndeterminate={partial}
            onChange={onChange}
        >
            <Checkbox.Content>
                <Checkbox.Control>
                    <Checkbox.Indicator />
                </Checkbox.Control>
            </Checkbox.Content>
        </Checkbox>
    );
}

export function SessionDocuments({
    initialId,
    officeEnabled = true,
    drafts = [],
    pdf,
    batchEnabled = false,
    onBack,
    onReview,
    onBatch,
    onQueue,
}: {
    initialId?: string;
    officeEnabled?: boolean;
    drafts?: CurrentDraft[];
    batchEnabled?: boolean;
    pdf?: CurrentPdf | null;
    onBack: () => void;
    onReview: (id: string) => void;
    onBatch?: () => void;
    onQueue?: () => void;
}) {
    const [rows, setRows] = useState<OfficeDocument[]>([]);
    const [jobs, setJobs] = useState<SessionJob[]>([]);
    const [batches, setBatches] = useState<Batch[]>([]);
    const [jobsError, setJobsError] = useState(false);
    const [batchError, setBatchError] = useState(false);
    const [active, setActive] = useState(initialId ?? (pdf ? "current-pdf" : null));
    const [checked, setChecked] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [now, setNow] = useState(Date.now);
    const [refresh, setRefresh] = useState(0);

    useEffect(() => {
        if (!officeEnabled) return;
        let live = true;
        const controller = new AbortController();
        const load = async () => {
            try {
                const result = await officeRequest<{ documents: OfficeDocument[] }>(
                    "documents-overview",
                    {
                        signal: controller.signal,
                    },
                );
                if (live) {
                    setRows(result.documents);
                    setError("");
                }
            } catch {
                if (live) setError("Список документов недоступен. Попробуйте обновить.");
            } finally {
                if (live) {
                    setLoading(false);
                    setNow(Date.now());
                }
            }
        };
        void load();
        const timer = setInterval(() => void load(), 5000);
        return () => {
            live = false;
            controller.abort();
            clearInterval(timer);
        };
    }, [officeEnabled, refresh]);

    const pdfJobKey = pdf?.jobIds.join(",") ?? "";
    useEffect(() => {
        const controller = new AbortController();
        const load = async () => {
            try {
                const response = await fetch("/api/jobs/documents", {
                    cache: "no-store",
                    signal: controller.signal,
                });
                if (!response.ok) throw new Error();
                const items = (await response.json()) as SessionJob[];
                if (controller.signal.aborted) return;
                setJobs(items);
                setJobsError(false);
            } catch {
                if (!controller.signal.aborted) setJobsError(true);
            } finally {
                if (!controller.signal.aborted) setNow(Date.now());
            }
        };
        void load();
        const timer = setInterval(() => void load(), 5000);
        return () => {
            controller.abort();
            clearInterval(timer);
        };
    }, [pdfJobKey, refresh]);

    useEffect(() => {
        if (!batchEnabled) return;
        const controller = new AbortController();
        const load = async () => {
            try {
                const result = await officeRequest<{ batches: Batch[] }>("batches", {
                    signal: controller.signal,
                });
                if (controller.signal.aborted) return;
                setBatches(result.batches);
                setBatchError(false);
            } catch {
                if (!controller.signal.aborted) setBatchError(true);
            }
        };
        void load();
        const timer = setInterval(() => void load(), 5000);
        return () => {
            controller.abort();
            clearInterval(timer);
        };
    }, [batchEnabled, refresh]);

    const available = officeEnabled ? rows.filter((row) => Date.parse(row.expires_at) > now) : [];
    const retained = jobs.filter((job) => job.expires_at === null || job.expires_at * 1000 > now);
    const pdfJobs = retained.filter((job) => pdf?.jobIds.includes(job.id));
    const pdfExpiry = Math.min(...pdfJobs.flatMap((job) => job.expires_at ?? []));
    const otherJobs = retained.filter((job) => !pdf?.jobIds.includes(job.id));
    const availableBatches = batchEnabled
        ? batches.filter((batch) => Date.parse(batch.expires_at) > now)
        : [];
    const entries: SessionRow[] = [
        ...(pdf
            ? [
                  {
                      id: "current-pdf",
                      filename: pdf.filename,
                      kind: "pdf",
                      state: pdf.status,
                      bytes: pdfJobs.reduce((total, job) => total + job.bytes, 0),
                      deadline: Number.isFinite(pdfExpiry)
                          ? remaining(new Date(pdfExpiry * 1000).toISOString(), now)
                          : pdfJobs.length
                            ? "После обработки"
                            : "Во вкладке",
                      remove: async () => {
                          const pending = await Promise.all(pdf.jobIds.map(removeJob));
                          pdf.remove();
                          return pending.some(Boolean);
                      },
                  },
              ]
            : []),
        ...drafts.map((draft) => ({
            id: draft.id,
            filename: draft.filename,
            kind: draft.kind,
            status: draft.result ? "Готов к скачиванию" : "Открыт во вкладке",
            state: draft.result ? "confirmed" : undefined,
            bytes: draft.result?.blob.size,
            deadline: "Во вкладке",
            remove: async () => {
                draft.remove();
                return false;
            },
        })),
        ...available.map((row) => ({
            id: row.id,
            filename: row.filename,
            kind: row.kind,
            state: row.state,
            bytes: row.stored_bytes ?? row.bytes,
            deadline: remaining(row.expires_at, now),
            remove: () => removeRetained(`/api/office/documents/${row.id}`),
        })),
        ...availableBatches.map((batch) => ({
            id: batch.id,
            filename: batch.filename,
            kind: "zip",
            state: batch.state,
            bytes: batch.bytes,
            deadline: remaining(batch.expires_at, now),
            remove: () => removeRetained(`/api/office/batches/${batch.id}`),
        })),
        ...otherJobs.map((job) => ({
            id: job.id,
            bytes: job.bytes,
            filename: job.filename || jobLabel(job),
            kind: job.filename.split(".").at(-1)?.toLowerCase() || "",
            state:
                job.status === "succeeded"
                    ? analysisKinds.has(job.kind)
                        ? "ready"
                        : "confirmed"
                    : job.status === "failed"
                      ? "error"
                      : "processing",
            status: job.status === "cancelling" ? "Удаляется" : undefined,
            deadline:
                job.expires_at === null
                    ? "После обработки"
                    : remaining(new Date(job.expires_at * 1000).toISOString(), now),
            remove: () => removeJob(job.id),
        })),
    ];
    const selection =
        entries.find((entry) => entry.id === active) ??
        entries.find((entry) => entry.state === "confirmed") ??
        entries[0];
    const draft = drafts.find((entry) => entry.id === selection?.id);
    const selected = available.find((entry) => entry.id === selection?.id);
    const selectedBatch = availableBatches.find((entry) => entry.id === selection?.id);
    const selectedJob = otherJobs.find((entry) => entry.id === selection?.id);
    const pdfSelected = selection?.id === "current-pdf";
    const loadingOffice = officeEnabled && loading;
    const listError = (officeEnabled && error) || jobsError || (batchEnabled && batchError);
    const selectedCount = entries.filter((row) => checked.has(row.id)).length;
    const ready = entries.filter((entry) => entry.state === "confirmed").length;
    const total = entries.length;
    const stored =
        available.reduce((sum, row) => sum + (row.stored_bytes ?? row.bytes), 0) +
        retained.reduce((sum, job) => sum + job.bytes, 0);

    async function remove(all: boolean) {
        const targets = entries.filter((row) => all || checked.has(row.id));
        if (!targets.length || busy) return;
        setBusy(true);
        setNotice("");
        const removed = new Set<string>();
        let pending = 0;
        for (const row of targets) {
            try {
                if (await row.remove()) pending += 1;
                removed.add(row.id);
            } catch {
                // Successful deletions still apply if a different file failed.
            }
        }
        setRows((previous) => previous.filter((row) => !removed.has(row.id)));
        setBatches((previous) => previous.filter((row) => !removed.has(row.id)));
        setJobs((previous) =>
            previous.filter(
                (row) =>
                    !removed.has(row.id) &&
                    !(removed.has("current-pdf") && pdf?.jobIds.includes(row.id)),
            ),
        );
        setChecked((previous) => new Set([...previous].filter((id) => !removed.has(id))));
        setNotice(
            [
                `Удалено: ${removed.size - pending}.`,
                pending ? `Очистка продолжается: ${pending}.` : "",
                removed.size < targets.length
                    ? `Не удалось удалить: ${targets.length - removed.size}.`
                    : "",
            ]
                .filter(Boolean)
                .join(" "),
        );
        setBusy(false);
        setRefresh((value) => value + 1);
    }

    return (
        <section className="session-documents" aria-label="Обзор выгрузки">
            <header className="session-documents__header">
                <div>
                    <h1>Готовые документы</h1>
                    {!loadingOffice && total > 0 && (
                        <p>
                            {ready} из {total} готовы к выгрузке
                        </p>
                    )}
                </div>
                <div className="flex flex-wrap gap-2">
                    {onQueue && (
                        <Button variant="secondary" onPress={onQueue}>
                            Очередь обработки
                        </Button>
                    )}
                    <Button variant="tertiary" onPress={onBack}>
                        Назад к документам
                    </Button>
                </div>
            </header>
            <div className="session-documents__grid">
                <Card className="session-documents__card">
                    <Card.Header className="session-documents__list-header">
                        <Card.Title>Документы сессии</Card.Title>
                        {stored > 0 && (
                            <span
                                className="text-muted text-sm"
                                title="Размер учтённых временных файлов на сервере"
                            >
                                На сервере: {formatBytes(stored)}
                            </span>
                        )}
                    </Card.Header>
                    <Card.Content className="session-documents__list">
                        {loadingOffice && (
                            <div className="session-documents__empty" role="status">
                                <Spinner size="sm" /> Загружаем документы
                            </div>
                        )}
                        {listError && (
                            <div role="alert" className="session-documents__empty">
                                Часть списка недоступна.
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    onPress={() => setRefresh((value) => value + 1)}
                                >
                                    Обновить
                                </Button>
                            </div>
                        )}
                        {!loadingOffice && !listError && total === 0 && (
                            <p className="session-documents__empty">
                                В этой сессии пока нет документов.
                            </p>
                        )}
                        {total > 0 && (
                            <Table>
                                <Table.ScrollContainer>
                                    <Table.Content
                                        aria-label="Документы сессии"
                                        className="session-documents__table"
                                    >
                                        <Table.Header>
                                            <Table.Column aria-label="Выбрать">
                                                <SelectionBox
                                                    label="Выбрать все документы"
                                                    selected={selectedCount === total}
                                                    partial={
                                                        selectedCount > 0 && selectedCount < total
                                                    }
                                                    onChange={(value) =>
                                                        setChecked(
                                                            new Set(
                                                                value
                                                                    ? entries.map((row) => row.id)
                                                                    : [],
                                                            ),
                                                        )
                                                    }
                                                />
                                            </Table.Column>
                                            <Table.Column isRowHeader>Имя файла</Table.Column>
                                            <Table.Column>Статус</Table.Column>
                                            <Table.Column className="session-documents__deadline">
                                                До удаления
                                            </Table.Column>
                                        </Table.Header>
                                        <Table.Body>
                                            {entries.map((row) => (
                                                <Table.Row
                                                    key={row.id}
                                                    id={row.id}
                                                    onAction={() => setActive(row.id)}
                                                    className={
                                                        selection?.id === row.id
                                                            ? "session-documents__active"
                                                            : ""
                                                    }
                                                >
                                                    <Table.Cell>
                                                        <SelectionBox
                                                            label={`Выбрать ${row.filename}`}
                                                            selected={checked.has(row.id)}
                                                            onChange={(value) =>
                                                                setChecked((previous) => {
                                                                    const next = new Set(previous);
                                                                    if (value) next.add(row.id);
                                                                    else next.delete(row.id);
                                                                    return next;
                                                                })
                                                            }
                                                        />
                                                    </Table.Cell>
                                                    <Table.Cell>
                                                        <DocumentName
                                                            filename={row.filename}
                                                            kind={row.kind}
                                                        />
                                                        {row.bytes ? (
                                                            <small className="text-muted whitespace-nowrap">
                                                                {formatBytes(row.bytes)}
                                                            </small>
                                                        ) : null}
                                                    </Table.Cell>
                                                    <Table.Cell>
                                                        {row.status ?? (
                                                            <ResultStatus state={row.state ?? ""} />
                                                        )}
                                                        <small className="session-documents__compact-deadline">
                                                            {row.deadline}
                                                        </small>
                                                    </Table.Cell>
                                                    <Table.Cell className="session-documents__deadline whitespace-nowrap">
                                                        {row.deadline}
                                                    </Table.Cell>
                                                </Table.Row>
                                            ))}
                                        </Table.Body>
                                    </Table.Content>
                                </Table.ScrollContainer>
                            </Table>
                        )}
                    </Card.Content>
                    {total > 0 && (
                        <Card.Footer className="session-documents__footer">
                            <DeleteDialog
                                count={selectedCount}
                                disabled={busy}
                                onConfirm={() => void remove(false)}
                            />
                            <DeleteDialog
                                count={total}
                                disabled={busy}
                                all
                                onConfirm={() => void remove(true)}
                            />
                        </Card.Footer>
                    )}
                    {notice && (
                        <p role="status" className="px-3 pb-3 text-sm">
                            {notice}
                        </p>
                    )}
                </Card>
                {draft ? (
                    <Card className="session-documents__card">
                        <Card.Header>
                            <Card.Title>{draft.filename}</Card.Title>
                        </Card.Header>
                        <Card.Content className="flex flex-col items-start gap-3">
                            <p className="text-muted">
                                Файл открыт в этой вкладке. Срок удаления временной копии здесь не
                                отображается.
                            </p>
                            {draft.result ? (
                                <Button
                                    size="sm"
                                    onPress={() => {
                                        if (draft.result)
                                            downloadArtifact(draft.result.blob, draft.result.name);
                                    }}
                                >
                                    <Download aria-hidden className="size-4" />
                                    Скачать результат
                                </Button>
                            ) : null}
                            <Button size="sm" onPress={draft.open}>
                                Вернуться к файлу
                            </Button>
                        </Card.Content>
                    </Card>
                ) : pdf && pdfSelected ? (
                    <PdfResult pdf={pdf} />
                ) : selected ? (
                    <OfficeResult
                        key={`${selected.id}:${selected.revision}:${selected.state}`}
                        row={selected}
                        onReview={() => onReview(selected.id)}
                    />
                ) : selectedBatch || selectedJob ? (
                    <Card className="session-documents__card">
                        <Card.Header>
                            <Card.Title>{selection?.filename}</Card.Title>
                            <Card.Description>
                                {selectedBatch
                                    ? "Пакет документов"
                                    : selectedJob && jobLabel(selectedJob)}
                            </Card.Description>
                        </Card.Header>
                        {selectedJob?.status === "succeeded" &&
                        ["apply_pdf", "restore_pdf", "restore_original", "unmask_file"].includes(
                            selectedJob.kind,
                        ) ? (
                            <RetainedResultDownload job={selectedJob} />
                        ) : null}
                        {selectedBatch &&
                        selectedBatch.entries.length > 0 &&
                        selectedBatch.entries.every(
                            (entry) => entry.document_id && entry.state === "confirmed",
                        ) ? (
                            <RetainedBatchDownload batch={selectedBatch} />
                        ) : null}
                        {selectedBatch && onBatch && (
                            <Card.Content>
                                <Button size="sm" onPress={onBatch}>
                                    Открыть пакетную обработку
                                </Button>
                            </Card.Content>
                        )}
                    </Card>
                ) : (
                    <Card className="session-documents__card">
                        <Card.Header>
                            <Card.Title>Предпросмотр</Card.Title>
                        </Card.Header>
                        <Card.Content>
                            <p className="text-muted">
                                Здесь появится замаскированный результат выбранного документа.
                            </p>
                        </Card.Content>
                    </Card>
                )}
            </div>
        </section>
    );
}

function RetainedBatchDownload({ batch }: { batch: Batch }) {
    const [error, setError] = useState(false);
    return (
        <Card.Content className="flex flex-col items-start gap-2">
            <Button
                size="sm"
                onPress={() => {
                    setError(false);
                    void downloadOffice(
                        `batches/${batch.id}/package`,
                        "office-batch.zip",
                        jsonRequest({ documents: batch.entries.map((entry) => entry.document_id) }),
                        batch.processing_policy?.profile,
                    ).catch(() => setError(true));
                }}
            >
                <Download aria-hidden className="size-4" />
                Скачать пакет с ключами
            </Button>
            {error ? <p role="alert">Пакет недоступен. Обновите список документов.</p> : null}
        </Card.Content>
    );
}

function RetainedResultDownload({ job }: { job: SessionJob }) {
    const [error, setError] = useState(false);
    const pdf = job.kind === "apply_pdf" || job.kind === "restore_pdf";
    const url = pdf ? `/api/pdf-results/${job.id}/pdf` : `/api/jobs/${job.id}/result`;
    const filename = pdf
        ? job.kind === "apply_pdf"
            ? "masked.pdf"
            : "restored.pdf"
        : "originals.zip";
    return (
        <Card.Content className="flex flex-col items-start gap-2">
            <Button
                size="sm"
                onPress={() => {
                    setError(false);
                    void downloadUrl(url, filename).catch(() => setError(true));
                }}
            >
                <Download aria-hidden className="size-4" />
                {pdf ? "Скачать PDF" : "Скачать результат"}
            </Button>
            {error ? <p role="alert">Результат недоступен. Обновите список документов.</p> : null}
        </Card.Content>
    );
}

function DocumentName({ filename, kind }: { filename: string; kind: string }) {
    return (
        <span className="session-documents__name">
            <Page aria-hidden className="size-5 shrink-0" />
            <span>
                <strong>{filename}</strong>
                <small>{formatLabel(kind)}</small>
            </span>
        </span>
    );
}

function DeleteDialog({
    count,
    disabled,
    all,
    onConfirm,
}: {
    count: number;
    disabled: boolean;
    all?: boolean;
    onConfirm: () => void;
}) {
    return (
        <AlertDialog>
            <Button
                variant={all ? "danger-soft" : "secondary"}
                size="sm"
                isDisabled={disabled || !count}
            >
                {all ? "Очистить сессию" : "Удалить выбранные"}
            </Button>
            <AlertDialog.Backdrop>
                <AlertDialog.Container>
                    <AlertDialog.Dialog>
                        <AlertDialog.Header>
                            <AlertDialog.Icon status="danger" />
                            <AlertDialog.Heading>Удалить документы из сессии?</AlertDialog.Heading>
                        </AlertDialog.Header>
                        <AlertDialog.Body>
                            <p>
                                Документов к удалению: {count}. Серверные копии будут удалены,
                                активная обработка будет отменена. Файлы во вкладке будут закрыты.
                            </p>
                        </AlertDialog.Body>
                        <AlertDialog.Footer>
                            <Button slot="close" variant="tertiary">
                                Отмена
                            </Button>
                            <Button slot="close" variant="danger" onPress={onConfirm}>
                                Удалить
                            </Button>
                        </AlertDialog.Footer>
                    </AlertDialog.Dialog>
                </AlertDialog.Container>
            </AlertDialog.Backdrop>
        </AlertDialog>
    );
}

function OfficeResult({ row, onReview }: { row: OfficeDocument; onReview: () => void }) {
    const [preview, setPreview] = useState<Blob | null>(null);
    const [previewError, setPreviewError] = useState(false);
    const printHost = useRef<HTMLDivElement>(null);
    const printRequest = useRef<AbortController | null>(null);
    const ready = row.state === "confirmed";
    const path = `documents/${row.id}`;
    const spreadsheet = ["xlsx", "xlsm"].includes(row.kind);
    const filename = spreadsheet ? "document.xlsx" : "document.docx";

    useEffect(() => {
        if (!ready) return;
        const controller = new AbortController();
        void fetch(`/api/office/${path}/result`, { cache: "no-store", signal: controller.signal })
            .then(async (response) => {
                if (!response.ok) throw new Error();
                const blob = await response.blob();
                if (!controller.signal.aborted) setPreview(blob);
            })
            .catch(() => {
                if (!controller.signal.aborted) setPreviewError(true);
            });
        return () => {
            controller.abort();
            printRequest.current?.abort();
        };
    }, [ready, path]);

    if (!ready) {
        return (
            <Card className="session-documents__card">
                <Card.Header>
                    <Card.Title>{row.filename}</Card.Title>
                    <Card.Description>
                        <ResultStatus state={row.state} />
                    </Card.Description>
                </Card.Header>
                <Card.Content>
                    <Button onPress={onReview}>Продолжить проверку</Button>
                </Card.Content>
            </Card>
        );
    }

    return (
        <ResultCard
            filename={row.filename}
            downloadLabel="Скачать документ"
            preview={
                previewError ? (
                    <p role="status">Предпросмотр недоступен. Файл можно скачать.</p>
                ) : !preview ? (
                    <Spinner aria-label="Загружаем предпросмотр" size="sm" />
                ) : spreadsheet ? (
                    <ResultWorkbook blob={preview} />
                ) : (
                    <DocxViewer blob={preview} highlightPlaceholders />
                )
            }
            download={() => downloadOffice(`${path}/result`, filename)}
            send={async () => {
                openReviewEmail(spreadsheet ? "XLSX" : "DOCX", row.filename, filename);
                await downloadOffice(`${path}/result`, filename);
            }}
            print={async () => {
                if (!printHost.current) return;
                printRequest.current?.abort();
                printRequest.current = new AbortController();
                await printOfficeResult(
                    row.id,
                    spreadsheet,
                    printHost.current,
                    printRequest.current.signal,
                );
            }}
            keys={() =>
                downloadOffice(`${path}/keys`, "keys.yaml", undefined, row.download_profile)
            }
            archive={(encryptZip) =>
                downloadOffice(
                    `${path}/archive`,
                    "document-and-keys.zip",
                    undefined,
                    row.download_profile,
                    encryptZip,
                )
            }
            extra={
                <>
                    <Button size="sm" variant="tertiary" onPress={onReview}>
                        Вернуться к проверке
                    </Button>
                    <div
                        ref={printHost}
                        className="fixed top-0 -left-[10000px] h-px w-px overflow-hidden"
                        aria-hidden
                    />
                </>
            }
        />
    );
}

function PdfResult({ pdf }: { pdf: CurrentPdf }) {
    if (!pdf.previewUrl || !pdf.download) {
        return (
            <Card className="session-documents__card">
                <Card.Header>
                    <Card.Title>{pdf.filename}</Card.Title>
                    <Card.Description>
                        <ResultStatus state={pdf.status} />
                    </Card.Description>
                </Card.Header>
                <Card.Content>
                    <Button onPress={pdf.open}>Продолжить проверку PDF</Button>
                </Card.Content>
            </Card>
        );
    }
    const url = pdf.previewUrl;
    return (
        <ResultCard
            filename={pdf.filename}
            downloadLabel="Скачать PDF"
            preview={
                <iframe
                    src={url}
                    title="Замаскированный PDF"
                    className="size-full min-h-64 w-full border-0"
                />
            }
            download={pdf.download}
            send={() => {
                window.open(
                    `mailto:?subject=${encodeURIComponent("Замаскированный PDF")}&body=${encodeURIComponent("Приложите скачанный файл masked.pdf.")}`,
                    "_blank",
                    "noopener",
                );
                pdf.download?.();
            }}
            print={() => {
                window.open(url, "_blank", "noopener");
            }}
            printLabel="Открыть для печати"
            keys={pdf.downloadKeys}
            archive={pdf.downloadArchive}
            extra={
                <>
                    {!pdf.downloadKeys ? (
                        <p className="text-muted text-sm">
                            Необратимый PDF: ключей восстановления нет.
                        </p>
                    ) : (
                        <p className="text-muted text-sm">
                            YAML содержит скрытые изображения. Ключ восстанавливает пиксели
                            подготовленных страниц.
                        </p>
                    )}
                    {pdf.details}
                    {pdf.edit && (
                        <Button size="sm" variant="tertiary" onPress={pdf.edit}>
                            Вернуться к проверке
                        </Button>
                    )}
                </>
            }
        />
    );
}

function ResultCard({
    filename,
    preview,
    download,
    send,
    print,
    keys,
    archive,
    extra,
    downloadLabel,
    printLabel = "Распечатать",
}: {
    filename: string;
    preview: ReactNode;
    download: () => void | Promise<void>;
    send: () => void | Promise<void>;
    print: () => void | Promise<void>;
    keys?: () => Promise<void>;
    archive?: (encryptZip?: boolean) => Promise<void>;
    extra?: ReactNode;
    downloadLabel: string;
    printLabel?: string;
}) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    async function run(action: () => void | Promise<void>) {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            await action();
        } catch (cause) {
            if (!(cause instanceof DOMException && cause.name === "AbortError"))
                setError(cause instanceof Error ? cause.message : "Действие не выполнено.");
        } finally {
            setBusy(false);
        }
    }

    return (
        <Card className="session-documents__card session-documents__result">
            <Card.Header>
                <Card.Title>{filename}</Card.Title>
                <Card.Description>Замаскированный документ</Card.Description>
            </Card.Header>
            <Card.Content className="session-documents__delivery">
                <div className="session-documents__preview" aria-label="Предпросмотр результата">
                    {preview}
                </div>
                <Button className="w-full" isDisabled={busy} onPress={() => void run(download)}>
                    <Download aria-hidden className="size-4" /> {downloadLabel}
                </Button>
                <div className="session-documents__actions">
                    <Button variant="secondary" isDisabled={busy} onPress={() => void run(send)}>
                        <MailOut aria-hidden className="size-4" /> Отправить
                    </Button>
                    <Button variant="secondary" isDisabled={busy} onPress={() => void run(print)}>
                        <Printer aria-hidden className="size-4" /> {printLabel}
                    </Button>
                </div>
                {(keys || archive) && (
                    <div className="session-documents__keys">
                        <h2>Ключи восстановления</h2>
                        <div className="session-documents__actions">
                            {keys && (
                                <Button
                                    variant="secondary"
                                    isDisabled={busy}
                                    onPress={() => void run(keys)}
                                >
                                    Скачать YAML
                                </Button>
                            )}
                            {archive && (
                                <>
                                    <Button
                                        variant="secondary"
                                        isDisabled={busy}
                                        onPress={() => void run(() => archive())}
                                    >
                                        Скачать ZIP-комплект
                                    </Button>
                                    <Button
                                        variant="secondary"
                                        isDisabled={busy}
                                        onPress={() => void run(() => archive(true))}
                                    >
                                        Скачать ZIP с паролем
                                    </Button>
                                </>
                            )}
                        </div>
                    </div>
                )}
                {error && (
                    <p role="alert" className="text-danger text-sm">
                        {error}
                    </p>
                )}
                {extra}
            </Card.Content>
        </Card>
    );
}
