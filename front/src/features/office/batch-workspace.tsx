"use client";

import { useEffect, useRef, useState } from "react";

import type { ProfileChoice } from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import { Button } from "@/shared/ui/button";
import { UploadDropzone } from "@/shared/ui/upload-dropzone";

import {
    downloadOffice,
    jsonRequest,
    officeRequest,
    statusLabel,
    type OfficeDocument,
} from "./api";
import { ConfirmedDocument } from "./confirmed-document";

type Batch = {
    id: string;
    filename: string;
    state: string;
    expires_at: string;
    entries: {
        index: number;
        filename: string;
        bytes: number;
        state: string;
        kind: string | null;
        document_id: string | null;
    }[];
};
export function BatchWorkspace() {
    const input = useRef<HTMLInputElement>(null);
    const [batches, setBatches] = useState<Batch[]>([]);
    const [documents, setDocuments] = useState<OfficeDocument[]>([]);
    const [selected, setSelected] = useState<string[]>([]);
    const [document, setDocument] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState("");
    const [file, setFile] = useState<File | null>(null);
    const [pendingFile, setPendingFile] = useState<File | null>(null);
    async function refresh() {
        const [batchList, documentList] = await Promise.all([
            officeRequest<{ batches: Batch[] }>("batches"),
            officeRequest<{ documents: OfficeDocument[] }>("documents"),
        ]);
        setBatches(batchList.batches);
        setDocuments(documentList.documents);
    }
    useEffect(() => {
        let cancelled = false;
        const refreshNow = async () => {
            try {
                const [batchList, documentList] = await Promise.all([
                    officeRequest<{ batches: Batch[] }>("batches"),
                    officeRequest<{ documents: OfficeDocument[] }>("documents"),
                ]);
                if (!cancelled) {
                    setBatches(batchList.batches);
                    setDocuments(documentList.documents);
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
    }, []);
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
        if (
            files.length !== 1 ||
            !/\.zip$/i.test(files[0].name) ||
            !files[0].size ||
            files[0].size > 20 * 1024 ** 2
        ) {
            setError("Выберите один ZIP до 20 МиБ, содержащий DOCX или RTF.");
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
            <p className="text-warning">
                RTF преобразуется в DOCX; XLSX, XLSM и PDF в пакет не входят. Профиль выбирается
                перед загрузкой содержимого и применяется к документам этого пакета.
            </p>
            <div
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
                    label="Пакет DOCX / RTF"
                    description="ZIP до 20 МиБ, не больше 20 записей. Каждая замена проверяется отдельно. Очередь и решения сохраняются на сервере 24 часа."
                    buttonLabel="Выбрать ZIP"
                    onChoose={() => input.current?.click()}
                    disabled={busy}
                    dragging={dragging}
                    files={file ? [file] : []}
                />
                <input
                    ref={input}
                    hidden
                    type="file"
                    accept=".zip,application/zip"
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
            {batches.map((batch) => (
                <article key={batch.id} className="bg-surface space-y-3 rounded-xl p-3">
                    <h2 className="font-semibold">
                        {batch.filename} · {statusLabel[batch.state] ?? "Обработка списка"}
                    </h2>
                    <table className="w-full text-left text-sm">
                        <thead>
                            <tr>
                                <th>Выбор</th>
                                <th>Документ</th>
                                <th>Размер</th>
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
                                                                  (id) => id !== entry.document_id,
                                                              ),
                                                    )
                                                }
                                            />
                                        )}
                                    </td>
                                    <td className="max-w-xs p-2 break-words">{entry.filename}</td>
                                    <td>{Math.ceil(entry.bytes / 1024)} КиБ</td>
                                    <td>{statusLabel[entry.state] ?? entry.state}</td>
                                    <td>
                                        {entry.document_id && (
                                            <Button onPress={() => setDocument(entry.document_id)}>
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
                            isDisabled={
                                busy ||
                                !batch.entries.some(
                                    (entry) =>
                                        entry.document_id && selected.includes(entry.document_id),
                                )
                            }
                            onPress={() =>
                                void perform(async () => {
                                    await officeRequest(
                                        `batches/${batch.id}/start`,
                                        jsonRequest({
                                            documents: batch.entries.flatMap((entry) =>
                                                entry.document_id &&
                                                selected.includes(entry.document_id)
                                                    ? [entry.document_id]
                                                    : [],
                                            ),
                                        }),
                                    );
                                    await refresh();
                                })
                            }
                        >
                            Запустить выбранные
                        </Button>
                        <Button
                            isDisabled={
                                busy || !batch.entries.some((entry) => entry.state === "confirmed")
                            }
                            onPress={() =>
                                void perform(() =>
                                    downloadOffice(`batches/${batch.id}/result`, "documents.zip"),
                                )
                            }
                        >
                            Скачать ZIP подтверждённых
                        </Button>
                        <Button
                            variant="tertiary"
                            isDisabled={busy}
                            onPress={() =>
                                void perform(async () => {
                                    await officeRequest(`batches/${batch.id}`, {
                                        method: "DELETE",
                                    });
                                    await refresh();
                                })
                            }
                        >
                            Удалить пакет сейчас
                        </Button>
                    </div>
                    <p className="text-muted text-xs">
                        ZIP содержит только подтверждённые DOCX с нейтральными именами. Ключи
                        скачиваются отдельно в проверке каждого документа.
                    </p>
                </article>
            ))}
            <details>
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
