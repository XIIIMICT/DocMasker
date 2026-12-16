"use client";

import { AlertDialog, Card } from "@heroui/react";
import { useEffect, useRef, useState } from "react";

import type { DocumentFormat, ProfileChoice } from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import { PdfWorkspace } from "@/features/pdf-ocr/workspace";
import type { Profile } from "@/features/protection/download";
import { JobFailedError, type JobStatus } from "@/shared/api/jobs-types";
import { Button } from "@/shared/ui/button";
import { ProcessingProgress, scanStages } from "@/shared/ui/processing-progress";

import { officeRequest, type OfficeDocument, type OfficeFeatures } from "./api";
import { BatchWorkspace, type OfficeBatch } from "./batch-workspace";
import { OfficeProgress } from "./office-progress";

type PdfTask = {
    id: string;
    review_job_id?: string;
    filename: string;
    status: JobStatus["status"];
    phase: string;
    progress: number;
    error_code: string | null;
    expires_at: number;
    profile: Profile;
};

type PendingUpload = {
    file: File;
    format: DocumentFormat;
    kind: "office" | "pdf" | "zip";
    profile: Profile;
};

const PROFILE_NAMES: Record<Profile, string> = {
    basic: "Базовый",
    enhanced: "Повышенный",
    strict: "Строгий",
};

function admit(files: File[], extensions: string[], profile: Profile): PendingUpload[] {
    const uploads: PendingUpload[] = [];
    for (const file of files) {
        const extension = file.name.split(".").at(-1)?.toLowerCase();
        if (!extension || !extensions.includes(extension)) {
            throw new Error(`Формат файла «${file.name}» недоступен для этого задания.`);
        }
        const kind = extension === "pdf" ? "pdf" : extension === "zip" ? "zip" : "office";
        if (!file.size || file.size > (kind === "zip" ? 20 : 25) * 1024 ** 2) {
            throw new Error(`Проверьте размер файла «${file.name}».`);
        }
        const format =
            kind === "pdf" ? "pdf" : ["xlsx", "xlsm"].includes(extension) ? "xlsx" : "docx";
        uploads.push({ file, format, kind, profile });
    }
    return uploads;
}

function expiry(timestamp: number, now: number) {
    return `До удаления: ${Math.max(0, Math.ceil((timestamp - now) / 60_000))} мин`;
}

function PdfProgress({ task }: { task: PdfTask }) {
    const ready = task.status === "succeeded";
    const failed = task.status === "failed";
    const running = task.status === "running";
    const recognizing = task.phase === "detection" || task.phase === "archive";
    const label = ready
        ? "Готов к рецензии"
        : failed
          ? "Ошибка обработки"
          : task.status === "cancelling"
            ? "Отменяется"
            : running
              ? recognizing
                  ? "Распознаём страницы"
                  : "Проверяем PDF"
              : "В очереди";
    return (
        <ProcessingProgress
            stages={scanStages}
            step={ready ? 2 : recognizing ? 1 : 0}
            label={label}
            value={running && recognizing && task.progress > 0 ? task.progress : undefined}
            working={running}
            state={ready ? "review" : failed ? "error" : running ? "active" : "waiting"}
            compact
        />
    );
}

export function OperatorQueue({
    active,
    profile,
    features,
    onBack,
    onReview,
}: {
    active: boolean;
    profile: Profile;
    features: OfficeFeatures;
    onBack: () => void;
    onReview: (id: string) => void;
}) {
    const [office, setOffice] = useState<OfficeDocument[]>([]);
    const [pdfs, setPdfs] = useState<PdfTask[]>([]);
    const [batches, setBatches] = useState<OfficeBatch[]>([]);
    const [uploads, setUploads] = useState<PendingUpload[]>([]);
    const [openPdf, setOpenPdf] = useState<string | null>(null);
    const [visitedPdfs, setVisitedPdfs] = useState<string[]>([]);
    const [openBatch, setOpenBatch] = useState<string | null>(null);
    const [refresh, setRefresh] = useState(0);
    const [now, setNow] = useState(Date.now);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [uploadError, setUploadError] = useState("");
    const [cancellingPdf, setCancellingPdf] = useState<string | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [deleteStatus, setDeleteStatus] = useState("");
    const submitting = useRef(false);
    const [submissionPending, setSubmissionPending] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const pdfEnabled =
        (profile === "strict"
            ? features.strict_pdf
            : profile === "enhanced"
              ? features.enhanced_pdf
              : features.basic_pdf) === true;
    const extensions = [
        "docx",
        "xlsx",
        ...(features.xlsm ? ["xlsm"] : []),
        ...(features.rtf ? ["rtf"] : []),
        ...(pdfEnabled ? ["pdf"] : []),
        ...(features.batch ? ["zip"] : []),
    ];

    useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        const signal = controller.signal;
        let timer: ReturnType<typeof setTimeout>;
        async function poll() {
            const [documents, scans, packages] = await Promise.allSettled([
                officeRequest<{ documents: OfficeDocument[] }>("documents-overview", { signal }),
                fetch("/api/review-pdf", { signal, cache: "no-store" }).then(async (response) => {
                    if (!response.ok) throw new Error();
                    return (await response.json()) as { documents: PdfTask[] };
                }),
                features.batch
                    ? officeRequest<{ batches: OfficeBatch[] }>("batches", { signal })
                    : Promise.resolve({ batches: [] }),
            ]);
            if (signal.aborted) return;
            if (documents.status === "fulfilled") setOffice(documents.value.documents);
            if (scans.status === "fulfilled") {
                const { documents: current } = scans.value;
                setPdfs(current);
                setVisitedPdfs((ids) => ids.filter((id) => current.some((item) => item.id === id)));
                setOpenPdf((id) => (current.some((item) => item.id === id) ? id : null));
            }
            if (packages.status === "fulfilled") setBatches(packages.value.batches);
            setLoadError(
                [documents, scans, packages].some((response) => response.status === "rejected"),
            );
            setLoading(false);
            setNow(Date.now());
            timer = setTimeout(() => void poll(), 3000);
        }
        void poll();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [active, features.batch, refresh]);

    const upload = uploads[0];
    async function submit(choice: ProfileChoice) {
        const next = uploads[0];
        if (!next || deleting || submitting.current) return;
        submitting.current = true;
        setSubmissionPending(true);
        try {
            const body = new FormData();
            body.set("file", next.file);
            body.set("selected_types", JSON.stringify(choice.attributes));
            body.set("processing_profile", next.profile);
            if (next.kind === "pdf") {
                body.set("operator_queue", "true");
                if (choice.snapshot) body.set("profile_snapshot", JSON.stringify(choice.snapshot));
                const response = await fetch("/api/review-pdf", { method: "POST", body });
                if (!response.ok) {
                    const error = await response.json().catch(() => null);
                    throw new Error(error?.detail ?? "Не удалось поставить PDF в очередь.");
                }
            } else {
                await officeRequest(next.kind === "zip" ? "batches" : "documents", {
                    method: "POST",
                    body,
                });
            }
            setUploads((files) => files.slice(1));
            setRefresh((value) => value + 1);
        } finally {
            submitting.current = false;
            setSubmissionPending(false);
        }
    }

    async function removeQueue(path: string) {
        if (deleting || submitting.current) return;
        setDeleting(true);
        setDeleteStatus("");
        try {
            const response = await fetch(path, { method: "DELETE" });
            if (!response.ok && response.status !== 404) throw new Error();
            const result = await response.json().catch(() => ({}));
            if (path === "/api/office/queue") {
                setUploads([]);
                setVisitedPdfs([]);
            }
            setDeleteStatus(
                result.failed
                    ? "Часть заданий не удалена. Повторите удаление."
                    : result.pending || result.deletion_pending
                      ? "Удаление запрошено. Ожидаем завершения отмены обработки."
                      : "Документы удалены.",
            );
        } catch {
            setDeleteStatus("Не удалось удалить задания. Повторите удаление.");
        } finally {
            setDeleting(false);
            setRefresh((value) => value + 1);
        }
    }

    async function cancelPdf(id: string) {
        if (cancellingPdf) return;
        setCancellingPdf(id);
        setUploadError("");
        try {
            const response = await fetch(`/api/jobs/${id}`, { method: "DELETE" });
            if (!response.ok) throw new Error();
        } catch {
            setUploadError("Не удалось отменить задание PDF.");
        } finally {
            setCancellingPdf(null);
            setRefresh((value) => value + 1);
        }
    }

    const childIds = new Set(
        batches.flatMap((batch) => batch.entries.map((entry) => entry.document_id)),
    );
    const standalone = office.filter((row) => !childIds.has(row.id));
    const visibleList = !openPdf && !openBatch;
    return (
        <div
            className="flex min-h-0 min-w-0 flex-1 flex-col"
            hidden={!active}
            style={active ? undefined : { display: "none" }}
        >
            {visitedPdfs.map((id) => {
                const task = pdfs.find((row) => row.id === id);
                if (!task || task.status !== "succeeded") return null;
                return (
                    <div
                        className={id === openPdf ? "flex min-h-0 flex-1 flex-col" : "hidden"}
                        key={id}
                    >
                        <p className="text-muted px-4 py-2 text-sm">
                            {task.filename} · ИБ {PROFILE_NAMES[task.profile]}
                        </p>
                        <PdfWorkspace
                            reviewJob={{
                                job_id: id,
                                current_job_id: task.review_job_id,
                                filename: task.filename,
                            }}
                            processingProfile={task.profile}
                            onChooseAnotherFile={() => setOpenPdf(null)}
                        />
                    </div>
                );
            })}
            {openBatch && (
                <>
                    <div className="shrink-0 p-4">
                        <Button variant="tertiary" onPress={() => setOpenBatch(null)}>
                            Назад к заданиям
                        </Button>
                    </div>
                    <BatchWorkspace
                        key={openBatch}
                        batchId={openBatch}
                        onDeleted={() => {
                            setOpenBatch(null);
                            setRefresh((value) => value + 1);
                        }}
                    />
                </>
            )}
            {visibleList && (
                <section className="session-documents" aria-label="Очередь обработки">
                    <header className="session-documents__header">
                        <h1>Очередь обработки</h1>
                        <QueueDelete
                            disabled={deleting || submissionPending}
                            all
                            onConfirm={() => void removeQueue("/api/office/queue")}
                        />
                        <Button variant="tertiary" onPress={onBack}>
                            К документам
                        </Button>
                    </header>
                    {deleteStatus && <p role="status">{deleteStatus}</p>}
                    {upload ? (
                        <>
                            <p className="text-muted text-sm">
                                Файлов к добавлению: {uploads.length} · ИБ{" "}
                                {PROFILE_NAMES[upload.profile]}
                            </p>
                            <ProfileScreen
                                key={uploads.length}
                                fileName={upload.file.name}
                                format={upload.format}
                                hasReview={false}
                                onDraft={() => {}}
                                onAnalyze={submit}
                                onBack={() => setUploads([])}
                            />
                        </>
                    ) : (
                        <>
                            <div className="flex flex-wrap items-center gap-3">
                                <Button
                                    isDisabled={deleting || submissionPending}
                                    onPress={() => input.current?.click()}
                                >
                                    Добавить задания
                                </Button>
                                <input
                                    ref={input}
                                    type="file"
                                    aria-label="Файлы для очереди"
                                    className="hidden"
                                    multiple
                                    accept={extensions
                                        .map((extension) => `.${extension}`)
                                        .join(",")}
                                    onChange={(event) => {
                                        const files = Array.from(event.currentTarget.files ?? []);
                                        event.currentTarget.value = "";
                                        try {
                                            setUploads(admit(files, extensions, profile));
                                            setUploadError("");
                                        } catch (error) {
                                            if (error instanceof Error)
                                                setUploadError(error.message);
                                        }
                                    }}
                                />
                                <span className="text-muted text-sm">
                                    ИБ {PROFILE_NAMES[profile]} ·{" "}
                                    {extensions.join(", ").toUpperCase()}
                                </span>
                            </div>
                            {loading && <p role="status">Загружаем задания…</p>}
                            {loadError && (
                                <p role="alert">Часть списка недоступна. Повторяем загрузку.</p>
                            )}
                            {uploadError && (
                                <p role="alert" className="text-danger">
                                    {uploadError}
                                </p>
                            )}
                            {!loading &&
                                !loadError &&
                                standalone.length + pdfs.length + batches.length === 0 && (
                                    <p className="text-muted">Заданий пока нет.</p>
                                )}
                            <ul className="grid gap-3">
                                {standalone.map((task) => (
                                    <li key={task.id}>
                                        <QueueCard
                                            name={task.filename}
                                            detail={expiry(Date.parse(task.expires_at), now)}
                                        >
                                            <QueueDelete
                                                disabled={deleting || submissionPending}
                                                onConfirm={() =>
                                                    void removeQueue(
                                                        `/api/office/documents/${task.id}`,
                                                    )
                                                }
                                            />
                                            <OfficeProgress
                                                status={task.state}
                                                processing={task.processing}
                                                errorCode={task.error_code}
                                                compact
                                            />
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                onPress={() => onReview(task.id)}
                                            >
                                                {task.state === "ready"
                                                    ? "Открыть рецензию"
                                                    : "Открыть документ"}
                                            </Button>
                                        </QueueCard>
                                    </li>
                                ))}
                                {pdfs.map((task) => (
                                    <li key={task.id}>
                                        <QueueCard
                                            name={task.filename}
                                            detail={`ИБ ${PROFILE_NAMES[task.profile]} · ${expiry(task.expires_at * 1000, now)}`}
                                        >
                                            <QueueDelete
                                                disabled={deleting || submissionPending}
                                                onConfirm={() =>
                                                    void removeQueue(
                                                        `/api/office/queue/pdf/${task.id}`,
                                                    )
                                                }
                                            />
                                            <PdfProgress task={task} />
                                            {task.status === "succeeded" && (
                                                <Button
                                                    size="sm"
                                                    variant="secondary"
                                                    onPress={() => {
                                                        setVisitedPdfs((ids) =>
                                                            ids.includes(task.id)
                                                                ? ids
                                                                : [...ids, task.id],
                                                        );
                                                        setOpenPdf(task.id);
                                                    }}
                                                >
                                                    Открыть рецензию
                                                </Button>
                                            )}
                                            {task.status === "failed" && (
                                                <p className="text-danger text-sm">
                                                    {
                                                        new JobFailedError(task.error_code ?? "")
                                                            .message
                                                    }
                                                </p>
                                            )}
                                            {(task.status === "queued" ||
                                                task.status === "running") && (
                                                <Button
                                                    size="sm"
                                                    variant="tertiary"
                                                    isDisabled={cancellingPdf !== null}
                                                    onPress={() => void cancelPdf(task.id)}
                                                >
                                                    Отменить
                                                </Button>
                                            )}
                                        </QueueCard>
                                    </li>
                                ))}
                                {batches.map((task) => {
                                    const ready = task.entries.filter(
                                        (entry) =>
                                            entry.state === "ready" || entry.state === "confirmed",
                                    ).length;
                                    return (
                                        <li key={task.id}>
                                            <QueueCard
                                                name={task.filename}
                                                detail={expiry(Date.parse(task.expires_at), now)}
                                            >
                                                <QueueDelete
                                                    disabled={deleting || submissionPending}
                                                    onConfirm={() =>
                                                        void removeQueue(
                                                            `/api/office/batches/${task.id}`,
                                                        )
                                                    }
                                                />
                                                {task.state === "ready" ? (
                                                    <p>
                                                        К рецензии или выгрузке: {ready} из{" "}
                                                        {task.entries.length}
                                                    </p>
                                                ) : (
                                                    <ProcessingProgress
                                                        stages={[
                                                            "Очередь",
                                                            "Проверка ZIP",
                                                            "Документы",
                                                        ]}
                                                        step={
                                                            task.processing?.phase === "queued"
                                                                ? 0
                                                                : 1
                                                        }
                                                        label={
                                                            task.state === "error"
                                                                ? "Ошибка пакета"
                                                                : task.processing?.phase ===
                                                                    "queued"
                                                                  ? "ZIP в очереди"
                                                                  : "Проверяем архив"
                                                        }
                                                        state={
                                                            task.state === "error"
                                                                ? "error"
                                                                : "waiting"
                                                        }
                                                        working={
                                                            task.state === "processing" &&
                                                            task.processing?.phase !== "queued"
                                                        }
                                                        compact
                                                    />
                                                )}
                                                {task.state === "error" && (
                                                    <p className="text-danger text-sm">
                                                        Не удалось проверить ZIP. Проверьте, что
                                                        архив открывается, и попробуйте загрузить
                                                        его снова.
                                                    </p>
                                                )}
                                                <Button
                                                    size="sm"
                                                    variant="secondary"
                                                    onPress={() => setOpenBatch(task.id)}
                                                >
                                                    Открыть пакет
                                                </Button>
                                            </QueueCard>
                                        </li>
                                    );
                                })}
                            </ul>
                        </>
                    )}
                </section>
            )}
        </div>
    );
}

function QueueCard({
    name,
    detail,
    children,
}: {
    name: string;
    detail: string;
    children: React.ReactNode;
}) {
    return (
        <Card>
            <Card.Header>
                <Card.Title className="break-all">{name}</Card.Title>
                <Card.Description>{detail}</Card.Description>
            </Card.Header>
            <Card.Content className="flex flex-col items-start gap-2">{children}</Card.Content>
        </Card>
    );
}

function QueueDelete({
    disabled,
    all = false,
    onConfirm,
}: {
    disabled: boolean;
    all?: boolean;
    onConfirm: () => void;
}) {
    return (
        <AlertDialog>
            <Button size="sm" variant="danger-soft" isDisabled={disabled}>
                {all ? "Очистить очередь" : "Удалить"}
            </Button>
            <AlertDialog.Backdrop>
                <AlertDialog.Container>
                    <AlertDialog.Dialog>
                        <AlertDialog.Header>
                            <AlertDialog.Heading>
                                {all ? "Очистить всю очередь?" : "Удалить документ?"}
                            </AlertDialog.Heading>
                        </AlertDialog.Header>
                        <AlertDialog.Body>
                            Серверные копии будут удалены, активная обработка отменена.{" "}
                            {all &&
                                "Будут удалены задания всех профилей этой сессии, включая не показанные в списке."}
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
