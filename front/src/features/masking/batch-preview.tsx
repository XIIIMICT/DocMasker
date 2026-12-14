"use client";

import { Table } from "@heroui/react";
import { useEffect, useRef, useState } from "react";

import { ProcessingProgress } from "@/shared/ui/processing-progress";
import { UploadDropzone } from "@/shared/ui/upload-dropzone";

interface BatchEntry {
    id: number;
    name: string;
    size: number;
    kind: "docx" | "rtf" | null;
}

export function BatchPreview() {
    const input = useRef<HTMLInputElement>(null);
    const request = useRef<AbortController | null>(null);
    const [dragging, setDragging] = useState(false);
    const [busy, setBusy] = useState(false);
    const [file, setFile] = useState<File | null>(null);
    const [entries, setEntries] = useState<BatchEntry[]>([]);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => () => request.current?.abort(), []);

    async function inspect(selected: FileList | null) {
        if (busy || !selected?.length) return;
        const zip = selected[0];
        if (selected.length !== 1 || !zip.name.toLowerCase().endsWith(".zip")) {
            setError("Выберите один ZIP с файлами DOCX и RTF.");
            return;
        }
        if (zip.size > 20 * 1024 * 1024) {
            setError("ZIP больше 20 МиБ.");
            return;
        }
        request.current?.abort();
        const controller = new AbortController();
        request.current = controller;
        setFile(zip);
        setError(null);
        setEntries([]);
        setBusy(true);
        try {
            const form = new FormData();
            form.append("file", zip, zip.name);
            const response = await fetch("/api/review-batch/inspect", {
                method: "POST",
                body: form,
                signal: controller.signal,
            });
            const summary = (await response.json().catch(() => null)) as {
                detail?: string;
                entries?: BatchEntry[];
            } | null;
            if (controller.signal.aborted) return;
            if (!response.ok || !Array.isArray(summary?.entries)) {
                setError(summary?.detail ?? "Не удалось проверить ZIP.");
                return;
            }
            setEntries(summary.entries);
        } catch {
            if (!controller.signal.aborted)
                setError("Не удалось загрузить ZIP. Попробуйте ещё раз.");
        } finally {
            if (!controller.signal.aborted) setBusy(false);
        }
    }

    return (
        <section
            className="flex min-w-0 flex-1 flex-col gap-4 overflow-auto p-4"
            aria-label="Пакет Word и RTF"
        >
            <div
                onDragOver={(event) => {
                    event.preventDefault();
                    if (!busy) setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                    event.preventDefault();
                    setDragging(false);
                    void inspect(event.dataTransfer.files);
                }}
            >
                <UploadDropzone
                    label="Пакет Word / RTF"
                    description="Один ZIP до 20 МиБ. Предпросмотр показывает список файлов, но не распознаёт и не маскирует их."
                    buttonLabel="Открыть ZIP"
                    onChoose={() => input.current?.click()}
                    dragging={dragging}
                    disabled={busy}
                    files={file ? [file] : []}
                />
                <input
                    ref={input}
                    type="file"
                    accept=".zip,application/zip"
                    hidden
                    onChange={(event) => {
                        void inspect(event.currentTarget.files);
                        event.currentTarget.value = "";
                    }}
                />
            </div>
            {busy ? (
                <ProcessingProgress
                    stages={["Проверка ZIP", "Список файлов"]}
                    step={0}
                    label="Загружаем ZIP и проверяем список файлов"
                    working
                />
            ) : null}
            {error ? (
                <p role="alert" className="text-danger">
                    {error}
                </p>
            ) : null}
            {entries.length ? (
                <Table>
                    <Table.ScrollContainer>
                        <Table.Content aria-label="Файлы в архиве">
                            <Table.Header>
                                <Table.Column isRowHeader>Файл</Table.Column>
                                <Table.Column>Размер</Table.Column>
                                <Table.Column>Состояние</Table.Column>
                            </Table.Header>
                            <Table.Body>
                                {entries.map((entry) => (
                                    <Table.Row key={entry.id} id={entry.id}>
                                        <Table.Cell className="[overflow-wrap:anywhere] whitespace-normal">
                                            {entry.name}
                                        </Table.Cell>
                                        <Table.Cell>{Math.ceil(entry.size / 1024)} КиБ</Table.Cell>
                                        <Table.Cell>
                                            {entry.kind
                                                ? "Найден · содержимое не проверено"
                                                : "Пропущен · другой формат"}
                                        </Table.Cell>
                                    </Table.Row>
                                ))}
                            </Table.Body>
                        </Table.Content>
                    </Table.ScrollContainer>
                </Table>
            ) : null}
        </section>
    );
}
