"use client";

import { Card } from "@heroui/react";
import { useEffect, useRef, useState } from "react";

import { cancelJob, waitForJobCompletion, type JobAccepted } from "@/shared/api/jobs";
import { Button } from "@/shared/ui/button";
import { ProcessingProgress, restoreStages } from "@/shared/ui/processing-progress";
import { UploadDropzone } from "@/shared/ui/upload-dropzone";

export interface PdfRecoveryProps {
    processingProfile?: "basic" | "enhanced" | "strict";
    file?: File | null;
    keysFile?: File | null;
    archiveFile?: File | null;
    onReset?: () => void;
}

/** Parent-supplied files use only the common uploader; no second drop target. */
export function PdfRecovery(props: PdfRecoveryProps) {
    const controlled =
        props.file !== undefined || props.keysFile !== undefined || props.archiveFile !== undefined;
    const [local, setLocal] = useState<{
        file: File | null;
        keysFile: File | null;
        archiveFile: File | null;
    }>({ file: null, keysFile: null, archiveFile: null });
    const file = controlled ? props.file : local.file;
    const keysFile = controlled ? props.keysFile : local.keysFile;
    const archive = controlled ? props.archiveFile : local.archiveFile;
    const [busy, setBusy] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<JobAccepted | null>(null);
    const resultBinding = useRef<
        [File | null | undefined, File | null | undefined, File | null | undefined] | null
    >(null);
    const [progress, setProgress] = useState(0);
    const input = useRef<HTMLInputElement>(null);
    const active = useRef<JobAccepted | null>(null);
    const request = useRef<AbortController | null>(null);
    const ready =
        result &&
        resultBinding.current?.[0] === file &&
        resultBinding.current?.[1] === keysFile &&
        resultBinding.current?.[2] === archive;
    useEffect(() => {
        request.current?.abort();
        if (active.current) void cancelJob(active.current);
        active.current = null;
        setResult(null);
        setBusy(false);
        setError(null);
        return () => {
            request.current?.abort();
            if (active.current) void cancelJob(active.current);
        };
    }, [file, keysFile, archive]);
    function choose(files: File[]) {
        setDragging(false);
        if (busy) return;
        const pdf = files.filter((f) => f.name.toLowerCase().endsWith(".pdf"));
        const yaml = files.filter((f) => /\.ya?ml$/i.test(f.name));
        if (files.length === 1 && /\.zip$/i.test(files[0].name)) {
            setLocal({ file: null, keysFile: null, archiveFile: files[0] });
            return;
        }
        if (files.length === 2 && pdf.length === 1 && yaml.length === 1) {
            setLocal({ file: pdf[0], keysFile: yaml[0], archiveFile: null });
            return;
        }
        setError(
            "Выберите PDF и YAML вместе либо один ZIP. Необратимый PDF без совместимых ключей восстановить нельзя.",
        );
    }
    async function restore() {
        if (busy || !(archive || (file && keysFile))) return;
        if (
            (archive?.size ?? file?.size ?? 0) > 128 * 1024 ** 2 ||
            (keysFile?.size ?? 0) > 16 * 1024 ** 2
        ) {
            setError("PDF/ZIP должен быть не больше 128 МиБ, YAML — не больше 16 МиБ.");
            setResult(null);
            return;
        }
        const operation = new AbortController();
        request.current = operation;
        setBusy(true);
        setError(null);
        setResult(null);
        setProgress(0);
        try {
            const form = new FormData();
            if (props.processingProfile) form.set("processing_profile", props.processingProfile);
            if (archive) form.set("archive", archive);
            else {
                form.set("file", file!);
                form.set("keys", keysFile!);
            }
            const response = await fetch("/api/restore-pdf", {
                method: "POST",
                body: form,
                signal: operation.signal,
            });
            if (!response.ok) {
                const body = await response.json().catch(() => null);
                throw new Error(body?.detail ?? "Не удалось начать восстановление PDF.");
            }
            const accepted = (await response.json()) as JobAccepted;
            if (operation.signal.aborted) {
                void cancelJob(accepted);
                return;
            }
            active.current = accepted;
            await waitForJobCompletion(accepted, operation.signal, (s) => setProgress(s.progress));
            if (!operation.signal.aborted) {
                resultBinding.current = [file, keysFile, archive];
                setResult(accepted);
            }
        } catch (cause) {
            if (!operation.signal.aborted)
                setError(cause instanceof Error ? cause.message : "Не удалось восстановить PDF.");
        } finally {
            if (!operation.signal.aborted) setBusy(false);
        }
    }
    return (
        <Card className="mx-auto w-full max-w-3xl" data-testid="pdf-recovery">
            <Card.Header>
                <Card.Title>Восстановление PDF по пиксельным ключам</Card.Title>
                <Card.Description>
                    Только точная пара PDF и отдельного YAML, созданная в режиме «PDF с ключами
                    восстановления».
                </Card.Description>
            </Card.Header>
            <Card.Content className="flex min-w-0 flex-col gap-3">
                <p className="text-sm">
                    Восстановятся пиксели подготовленных страниц. Исходные байты, цвет скана,
                    OCR-слой, подписи, векторы и вложения не возвращаются. YAML содержит скрытые
                    изображения: храните его отдельно.
                </p>
                {!controlled ? (
                    <div
                        className="pdf-recovery-upload"
                        onDragOver={(e) => {
                            if (!Array.from(e.dataTransfer.types).includes("Files")) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setDragging(true);
                        }}
                        onDragLeave={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                                setDragging(false);
                        }}
                        onDrop={(e) => {
                            if (
                                !Array.from(e.dataTransfer.types).includes("Files") &&
                                !e.dataTransfer.files.length
                            )
                                return;
                            e.preventDefault();
                            e.stopPropagation();
                            choose(Array.from(e.dataTransfer.files));
                        }}
                    >
                        <UploadDropzone
                            label="Перетащите PDF и YAML или ZIP"
                            description="Точная пара PDF с пиксельными ключами или один ZIP-комплект"
                            buttonLabel="Выбрать PDF и YAML или ZIP"
                            onChoose={() => input.current?.click()}
                            dragging={dragging}
                            disabled={busy}
                            files={
                                archive
                                    ? [archive]
                                    : [file, keysFile].filter((f): f is File => f != null)
                            }
                        />
                        <input
                            ref={input}
                            hidden
                            type="file"
                            multiple
                            accept=".pdf,.yaml,.yml,.zip"
                            onChange={(e) => {
                                choose(Array.from(e.target.files ?? []));
                                e.target.value = "";
                            }}
                        />
                    </div>
                ) : null}
                <p className="text-muted text-sm break-words">
                    {archive
                        ? archive.name
                        : file
                          ? `${file.name}${keysFile ? ` + ${keysFile.name}` : " · нужен отдельный YAML"}`
                          : "Выберите пару PDF + YAML или ZIP в общей области загрузки."}
                </p>
                {error ? (
                    <p role="alert" className="text-danger">
                        {error}
                    </p>
                ) : null}
                {busy ? (
                    <ProcessingProgress
                        stages={restoreStages}
                        step={progress >= 95 ? 3 : progress ? 2 : 0}
                        label="Восстанавливаем PDF"
                        value={progress || undefined}
                        working
                    />
                ) : null}
                <Button
                    isDisabled={busy || !(archive || (file && keysFile))}
                    onPress={() => void restore()}
                >
                    Восстановить PDF
                </Button>
                {busy ? (
                    <Button
                        variant="tertiary"
                        onPress={() => {
                            request.current?.abort();
                            if (active.current) void cancelJob(active.current);
                            setBusy(false);
                            setResult(null);
                        }}
                    >
                        Отменить восстановление
                    </Button>
                ) : null}
                {ready && result ? (
                    <a
                        className="text-accent underline"
                        href={`/api/pdf-results/${result.job_id}/pdf`}
                        download="restored.pdf"
                    >
                        Скачать восстановленный PDF
                    </a>
                ) : null}
                {props.onReset ? (
                    <Button variant="tertiary" isDisabled={busy} onPress={props.onReset}>
                        Выбрать другую пару
                    </Button>
                ) : null}
            </Card.Content>
        </Card>
    );
}
