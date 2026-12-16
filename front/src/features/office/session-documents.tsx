"use client";

import { AlertDialog, Card, Checkbox, Chip, Spinner, Table } from "@heroui/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { openReviewEmail } from "@/features/masking/review-email";
import { Button } from "@/shared/ui/button";
import { DocxViewer } from "@/shared/ui/docx-viewer";
import { Download, MailOut, Page, Printer } from "@/shared/ui/icons";

import { downloadOffice, officeRequest, statusLabel, type OfficeDocument } from "./api";
import { printOfficeResult } from "./print-result";
import { ResultWorkbook } from "./result-workbook";

export type CurrentPdf = {
    filename: string;
    previewUrl?: string;
    status: "ready" | "processing" | "confirmed" | "error";
    open: () => void;
    edit?: () => void;
    details?: ReactNode;
    download?: () => void;
    downloadKeys?: () => Promise<void>;
    downloadArchive?: (encryptZip?: boolean) => Promise<void>;
};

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
    pdf,
    onBack,
    onReview,
    onQueue,
}: {
    initialId?: string;
    officeEnabled?: boolean;
    pdf?: CurrentPdf | null;
    onBack: () => void;
    onReview: (id: string) => void;
    onQueue?: () => void;
}) {
    const [rows, setRows] = useState<OfficeDocument[]>([]);
    const [active, setActive] = useState(initialId ?? (pdf ? "current-pdf" : null));
    const [checked, setChecked] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(officeEnabled);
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

    const available = rows.filter((row) => Date.parse(row.expires_at) > now);
    const selected =
        active === "current-pdf" && pdf
            ? null
            : (available.find((row) => row.id === active) ??
              available.find((row) => row.state === "confirmed") ??
              available[0]);
    const pdfSelected = Boolean(pdf && (active === "current-pdf" || !selected));
    const selectedCount = available.filter((row) => checked.has(row.id)).length;
    const ready =
        available.filter((row) => row.state === "confirmed").length +
        Number(pdf?.status === "confirmed");
    const total = available.length + Number(Boolean(pdf));
    const stored = available.reduce((sum, row) => sum + (row.stored_bytes ?? row.bytes), 0);

    async function remove(all: boolean) {
        const targets = available.filter((row) => all || checked.has(row.id));
        if (!targets.length || busy) return;
        setBusy(true);
        setNotice("");
        const removed = new Set<string>();
        let pending = 0;
        for (const row of targets) {
            try {
                const result = await officeRequest<{ deletion_pending: boolean }>(
                    `documents/${row.id}`,
                    { method: "DELETE" },
                );
                removed.add(row.id);
                if (result.deletion_pending) pending += 1;
            } catch {
                // Successful deletions still apply if a different file failed.
            }
        }
        setRows((previous) => previous.filter((row) => !removed.has(row.id)));
        setChecked((previous) => new Set([...previous].filter((id) => !removed.has(id))));
        setNotice(
            [
                `Удалено: ${removed.size - pending}.`,
                pending ? `Доступ закрыт, очистка продолжается: ${pending}.` : "",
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
                    {!loading && total > 0 && (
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
                        {officeEnabled && !loading && available.length > 0 && (
                            <span
                                className="text-muted text-sm"
                                title="Файлы и артефакты Office в активных проверках"
                            >
                                Занято в Office: {formatBytes(stored)}
                            </span>
                        )}
                    </Card.Header>
                    <Card.Content className="session-documents__list">
                        {loading && (
                            <div className="session-documents__empty" role="status">
                                <Spinner size="sm" /> Загружаем документы
                            </div>
                        )}
                        {error && (
                            <div role="alert" className="session-documents__empty">
                                {error}
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    onPress={() => setRefresh((value) => value + 1)}
                                >
                                    Обновить
                                </Button>
                            </div>
                        )}
                        {!loading && !error && total === 0 && (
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
                                                {available.length > 0 && (
                                                    <SelectionBox
                                                        label="Выбрать все документы Office"
                                                        selected={
                                                            selectedCount === available.length
                                                        }
                                                        partial={
                                                            selectedCount > 0 &&
                                                            selectedCount < available.length
                                                        }
                                                        onChange={(value) =>
                                                            setChecked(
                                                                new Set(
                                                                    value
                                                                        ? available.map(
                                                                              (row) => row.id,
                                                                          )
                                                                        : [],
                                                                ),
                                                            )
                                                        }
                                                    />
                                                )}
                                            </Table.Column>
                                            <Table.Column isRowHeader>Имя файла</Table.Column>
                                            <Table.Column>Статус</Table.Column>
                                            <Table.Column className="session-documents__deadline">
                                                До удаления
                                            </Table.Column>
                                        </Table.Header>
                                        <Table.Body>
                                            {pdf && (
                                                <Table.Row
                                                    id="current-pdf"
                                                    onAction={() => setActive("current-pdf")}
                                                    className={
                                                        pdfSelected
                                                            ? "session-documents__active"
                                                            : ""
                                                    }
                                                >
                                                    <Table.Cell />
                                                    <Table.Cell>
                                                        <DocumentName
                                                            filename={pdf.filename}
                                                            kind="pdf"
                                                        />
                                                    </Table.Cell>
                                                    <Table.Cell>
                                                        <ResultStatus state={pdf.status} />
                                                        <small className="session-documents__compact-deadline">
                                                            Текущий PDF
                                                        </small>
                                                    </Table.Cell>
                                                    <Table.Cell className="session-documents__deadline">
                                                        <span className="text-muted">
                                                            Текущий PDF
                                                        </span>
                                                    </Table.Cell>
                                                </Table.Row>
                                            )}
                                            {available.map((row) => (
                                                <Table.Row
                                                    key={row.id}
                                                    id={row.id}
                                                    onAction={() => setActive(row.id)}
                                                    className={
                                                        selected?.id === row.id && !pdfSelected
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
                                                    </Table.Cell>
                                                    <Table.Cell>
                                                        <ResultStatus state={row.state} />
                                                        <small className="session-documents__compact-deadline">
                                                            До удаления:{" "}
                                                            {remaining(row.expires_at, now)}
                                                        </small>
                                                    </Table.Cell>
                                                    <Table.Cell className="session-documents__deadline whitespace-nowrap">
                                                        {remaining(row.expires_at, now)}
                                                    </Table.Cell>
                                                </Table.Row>
                                            ))}
                                        </Table.Body>
                                    </Table.Content>
                                </Table.ScrollContainer>
                            </Table>
                        )}
                    </Card.Content>
                    {available.length > 0 && (
                        <Card.Footer className="session-documents__footer">
                            <DeleteDialog
                                count={selectedCount}
                                disabled={busy}
                                onConfirm={() => void remove(false)}
                            />
                            <DeleteDialog
                                count={available.length}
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
                {pdf && pdfSelected ? (
                    <PdfResult pdf={pdf} />
                ) : selected ? (
                    <OfficeResult
                        key={`${selected.id}:${selected.revision}:${selected.state}`}
                        row={selected}
                        onReview={() => onReview(selected.id)}
                    />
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
                {all ? "Очистить сессию Office" : "Удалить выбранные"}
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
                                Документов к удалению: {count}. Доступ к результатам и ключам
                                закроется. Активная обработка будет отменена.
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
