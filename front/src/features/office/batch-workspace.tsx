"use client";

import JSZip from "jszip";
import { useEffect, useRef, useState } from "react";

import type { ProfileChoice } from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import type { Profile } from "@/features/protection/download";
import { Button } from "@/shared/ui/button";
import { ProcessingProgress, type ProcessingSnapshot } from "@/shared/ui/processing-progress";
import { UploadDropzone } from "@/shared/ui/upload-dropzone";

import {
    downloadOffice,
    jsonRequest,
    officeRequest,
    statusLabel,
    type OfficeDocument,
    type OfficeProcessing,
} from "./api";
import { ConfirmedDocument } from "./confirmed-document";
import { OfficeProgress } from "./office-progress";

const BATCH_UPLOAD_LIMIT = 20 * 1024 ** 2;

export function zipFileError(file: File): string | null {
    return /\.zip$/i.test(file.name) && file.size > 0 && file.size <= BATCH_UPLOAD_LIMIT
        ? null
        : "Выберите один непустой ZIP до 20 МиБ.";
}

export type OfficeBatch = {
    id: string;
    filename: string;
    state: string;
    expires_at: string;
    bytes?: number;
    processing?: ProcessingSnapshot | null;
    processing_policy?: { profile: Profile } | null;
    entries: {
        index: number;
        filename: string;
        bytes: number;
        state: string;
        kind: string | null;
        reason: string | null;
        document_id: string | null;
        processing?: OfficeProcessing;
    }[];
};
async function loadWorkspace(batchId?: string) {
    if (batchId) {
        const batch = await officeRequest<OfficeBatch>(`batches/${batchId}`);
        return { batches: [batch], documents: [] };
    }
    const [batchList, documentList] = await Promise.all([
        officeRequest<{ batches: OfficeBatch[] }>("batches"),
        officeRequest<{ documents: OfficeDocument[] }>("documents"),
    ]);
    return { batches: batchList.batches, documents: documentList.documents };
}

export type Batch = OfficeBatch;
export function BatchWorkspace({
    profile = "basic",
    initialFile,
    batchId,
    onDeleted,
}: {
    profile?: Profile;
    initialFile?: File;
    batchId?: string;
    onDeleted?: () => void;
} = {}) {
    const input = useRef<HTMLInputElement>(null);
    const [batches, setBatches] = useState<OfficeBatch[]>([]);
    const [documents, setDocuments] = useState<OfficeDocument[]>([]);
    const [selected, setSelected] = useState<string[]>([]);
    const [document, setDocument] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState("");
    const [file, setFile] = useState<File | null>(null);
    const [pendingFile, setPendingFile] = useState<File | null>(initialFile ?? null);
    async function refresh() {
        const result = await loadWorkspace(batchId);
        setBatches(result.batches);
        setDocuments(result.documents);
    }
    useEffect(() => {
        let cancelled = false;
        const refreshNow = async () => {
            try {
                const result = await loadWorkspace(batchId);
                if (!cancelled) {
                    setBatches(result.batches);
                    setDocuments(result.documents);
                }
            } catch {
                if (!cancelled) setError("Список недоступен. Обновите страницу.");
            }
        };
        void refreshNow();
        const timer = setInterval(() => {
            void refreshNow();
        }, 2000);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [batchId]);
    async function perform(action: () => Promise<void>) {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            await action();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Операция не выполнена.");
        } finally {
            setBusy(false);
        }
    }
    async function upload(files: File[]) {
        if (busy) return;
        if (files.length && files.every((item) => /\.(docx|xlsx|rtf|xlsm)$/i.test(item.name))) {
            if (
                files.length > 20 ||
                files.some((item) => !item.size) ||
                files.reduce((total, item) => total + item.size, 0) > BATCH_UPLOAD_LIMIT
            ) {
                setError("Выберите до 20 непустых документов общим размером до 20 МиБ.");
                return;
            }
            await perform(async () => {
                const zip = new JSZip();
                for (const [index, item] of files.entries()) {
                    const name = item.name.replace(/[\\/:]/g, "_");
                    zip.file(`${index + 1}-${name}`, await item.arrayBuffer());
                }
                const packed = await zip.generateAsync({ type: "blob" });
                if (packed.size > BATCH_UPLOAD_LIMIT) throw new Error("Готовый ZIP больше 20 МиБ.");
                setPendingFile(new File([packed], "Пакет документов.zip"));
            });
            return;
        }
        if (files.length !== 1 || zipFileError(files[0])) {
            setError("Выберите документы DOCX, XLSX, RTF или XLSM либо один ZIP до 20 МиБ.");
            return;
        }
        setError("");
        setPendingFile(files[0]);
    }
    async function begin(choice: ProfileChoice) {
        if (!pendingFile) return;
        const body = new FormData();
        body.append("file", pendingFile);
        body.append("selected_types", JSON.stringify(choice.attributes));
        body.append("processing_profile", profile);
        await officeRequest("batches", { method: "POST", body });
        setFile(pendingFile);
        setPendingFile(null);
        await refresh();
    }
    if (pendingFile)
        return (
            <ProfileScreen
                fileName={pendingFile.name}
                format="docx"
                hasReview={false}
                onDraft={() => {}}
                onAnalyze={begin}
                onBack={() => setPendingFile(null)}
            />
        );
    if (document)
        return (
            <ConfirmedDocument
                key={document}
                documentId={document}
                onBack={() => {
                    setDocument(null);
                    void refresh();
                }}
            />
        );
    return (
        <section
            className="min-w-0 flex-1 space-y-4 overflow-auto p-4"
            aria-label="Пакетная обработка Office"
        >
            <p className={batchId ? "hidden" : "text-warning"}>
                Пакет принимает Word, Excel, RTF и Excel с VBA. RTF выдаётся в DOCX, XLSM — в XLSX
                без VBA.
            </p>
            <div
                className={batchId ? "hidden" : undefined}
                onDragOverCapture={(event) => {
                    if (event.dataTransfer.types.includes("Files")) {
                        event.preventDefault();
                        event.stopPropagation();
                        if (!busy) setDragging(true);
                    }
                }}
                onDragLeaveCapture={() => setDragging(false)}
                onDropCapture={(event) => {
                    if (event.dataTransfer.types.includes("Files")) {
                        event.preventDefault();
                        event.stopPropagation();
                        setDragging(false);
                        void upload(Array.from(event.dataTransfer.files));
                    }
                }}
            >
                <UploadDropzone
                    label="Пакет документов"
                    description="До 20 документов или один ZIP до 20 МиБ. Очередь и решения сохраняются на сервере 2 часа."
                    buttonLabel="Выбрать документы или ZIP"
                    onChoose={() => input.current?.click()}
                    disabled={busy}
                    dragging={dragging}
                    files={file ? [file] : []}
                />
                <input
                    ref={input}
                    hidden
                    type="file"
                    accept=".zip,.docx,.xlsx,.rtf,.xlsm"
                    multiple
                    onChange={(event) => {
                        void upload(Array.from(event.currentTarget.files ?? []));
                        event.currentTarget.value = "";
                    }}
                />
            </div>
            {error && (
                <p role="alert" className="text-danger">
                    {error}
                </p>
            )}
            {batches.map((batch) => {
                const files = batch.entries.filter((entry) => entry.document_id);
                const ready = files.filter((entry) => entry.state === "confirmed").length;
                const selectedEntries = batch.entries.filter(
                    (entry) => entry.document_id && selected.includes(entry.document_id),
                );
                return (
                    <article key={batch.id} className="bg-surface space-y-3 rounded-xl p-3">
                        <h2 className="font-semibold">
                            {batch.filename} · {statusLabel[batch.state] ?? "Обработка списка"}
                        </h2>
                        {batch.state === "queued" || batch.state === "processing" ? (
                            <ProcessingProgress
                                stages={["Очередь", "Проверка ZIP", "Список файлов"]}
                                step={batch.processing?.phase === "queued" ? 0 : 1}
                                label={
                                    batch.processing?.phase === "queued"
                                        ? "ZIP в очереди"
                                        : "Проверяем архив"
                                }
                                working
                            />
                        ) : (
                            files.length > 0 && (
                                <ProcessingProgress
                                    stages={["Проверка ZIP", "Документы", "Выгрузка"]}
                                    step={ready === files.length ? 3 : 1}
                                    label={`Готово к выгрузке: ${ready} из ${files.length}`}
                                    value={Math.round((100 * ready) / files.length)}
                                    working
                                />
                            )
                        )}
                        <table className="w-full text-left text-sm">
                            <thead>
                                <tr>
                                    <th>Выбор</th>
                                    <th>Документ</th>
                                    <th>Размер</th>
                                    <th>Формат результата</th>
                                    <th>Состояние</th>
                                    <th>Проверка</th>
                                </tr>
                            </thead>
                            <tbody>
                                {batch.entries.map((entry) => (
                                    <tr key={entry.index}>
                                        <td>
                                            {entry.document_id && (
                                                <input
                                                    type="checkbox"
                                                    aria-label={`Выбрать ${entry.filename}`}
                                                    checked={selected.includes(entry.document_id)}
                                                    onChange={(event) =>
                                                        setSelected((value) =>
                                                            event.target.checked
                                                                ? [...value, entry.document_id!]
                                                                : value.filter(
                                                                      (id) =>
                                                                          id !== entry.document_id,
                                                                  ),
                                                        )
                                                    }
                                                />
                                            )}
                                        </td>
                                        <td className="max-w-xs p-2 break-words">
                                            {entry.filename}
                                        </td>
                                        <td>{Math.ceil(entry.bytes / 1024)} КиБ</td>
                                        <td>
                                            {entry.kind === "xlsm"
                                                ? "XLSX без VBA"
                                                : entry.kind === "xlsx"
                                                  ? "XLSX"
                                                  : entry.kind
                                                    ? "DOCX"
                                                    : "—"}
                                        </td>
                                        <td>
                                            {entry.reason === "format_disabled" ? (
                                                "Формат отключён"
                                            ) : entry.reason === "unsupported_document" ? (
                                                "Формат не поддерживается"
                                            ) : (
                                                <OfficeProgress
                                                    status={entry.state}
                                                    processing={entry.processing}
                                                    errorCode={entry.reason}
                                                    compact
                                                />
                                            )}
                                        </td>
                                        <td>
                                            {entry.document_id && (
                                                <Button
                                                    onPress={() => setDocument(entry.document_id)}
                                                >
                                                    Открыть
                                                </Button>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        <div className="flex flex-wrap gap-2">
                            <Button
                                isDisabled={busy || !selectedEntries.length}
                                onPress={() =>
                                    void perform(async () => {
                                        await officeRequest(
                                            `batches/${batch.id}/start`,
                                            jsonRequest({
                                                documents: selectedEntries.map(
                                                    (entry) => entry.document_id,
                                                ),
                                            }),
                                        );
                                        await refresh();
                                    })
                                }
                            >
                                Запустить выбранные
                            </Button>
                            {[false, true].map((encryptZip) => (
                                <Button
                                    key={String(encryptZip)}
                                    variant={encryptZip ? "secondary" : "primary"}
                                    isDisabled={
                                        busy ||
                                        !selectedEntries.length ||
                                        selectedEntries.some((entry) => entry.state !== "confirmed")
                                    }
                                    onPress={() =>
                                        void perform(() =>
                                            downloadOffice(
                                                `batches/${batch.id}/package`,
                                                "office-batch.zip",
                                                jsonRequest({
                                                    documents: selectedEntries.map(
                                                        (entry) => entry.document_id,
                                                    ),
                                                }),
                                                batch.processing_policy?.profile,
                                                encryptZip,
                                            ),
                                        )
                                    }
                                >
                                    {encryptZip
                                        ? "Скачать ZIP с паролем"
                                        : "Скачать пакет с ключами"}
                                </Button>
                            ))}
                            <Button
                                variant="tertiary"
                                isDisabled={busy}
                                onPress={() =>
                                    void perform(async () => {
                                        await officeRequest(`batches/${batch.id}`, {
                                            method: "DELETE",
                                        });
                                        if (onDeleted) onDeleted();
                                        else await refresh();
                                    })
                                }
                            >
                                Удалить пакет сейчас
                            </Button>
                        </div>
                        <p className="text-muted text-xs">
                            Пар в выгрузке:{" "}
                            {
                                batch.entries.filter(
                                    (entry) =>
                                        entry.document_id && selected.includes(entry.document_id),
                                ).length
                            }
                            . Для скачивания подтвердите все выбранные документы.
                        </p>
                    </article>
                );
            })}
            <details className={batchId ? "hidden" : undefined}>
                <summary>Продолжить сохранённую проверку</summary>
                {documents.map((item) => (
                    <p key={item.id}>
                        <Button onPress={() => setDocument(item.id)}>
                            {item.filename} · {statusLabel[item.state]}
                        </Button>
                    </p>
                ))}
            </details>
        </section>
    );
}
