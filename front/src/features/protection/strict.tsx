"use client";
import { useState } from "react";

import { officeRequest } from "@/features/office/api";
import { BatchWorkspace } from "@/features/office/batch-workspace";
import { ConfirmedDocument } from "@/features/office/confirmed-document";
import type { CurrentPdf } from "@/features/office/session-documents";
import { PdfWorkspace } from "@/features/pdf-ocr/workspace";
import { createMaskedDownloadArchive } from "@/shared/api/mask-archive";
import { ProcessingProgress } from "@/shared/ui/processing-progress";

import { beginDownload, downloadArtifact, reportFailure } from "./download";

export function StrictOffice({
    rtf,
    pdf,
    xlsm = false,
    batch = false,
    profile = "strict",
    onReady,
    onOfficeReview,
    onSessionPdf,
}: {
    rtf: boolean;
    pdf: boolean;
    xlsm?: boolean;
    batch?: boolean;
    profile?: "strict" | "enhanced";
    onReady?: (id: string) => void;
    onOfficeReview?: (id: string) => void;
    onSessionPdf?: (pdf: CurrentPdf | null) => void;
}) {
    const [file, setFile] = useState<File | null>(null);
    const [error, setError] = useState("");
    const [drag, highlight] = useState(false);
    const accept = [
        ".docx",
        ".xlsx",
        ".txt",
        ...(rtf ? [".rtf"] : []),
        ...(pdf ? [".pdf"] : []),
        ...(xlsm ? [".xlsm"] : []),
        ...(batch ? [".zip"] : []),
    ];
    const label = profile === "strict" ? "Строгий профиль" : "Повышенный профиль";
    function choose(files: FileList | null) {
        highlight(false);
        const f = files?.[0];
        if (
            files?.length !== 1 ||
            !f ||
            !accept.some((x) => f.name.toLowerCase().endsWith(x)) ||
            !f.size ||
            f.size > (f.name.toLowerCase().endsWith(".zip") ? 20 : 25) * 1024 ** 2
        ) {
            setError("Выберите один поддерживаемый документ до 25 МиБ.");
            return;
        }
        setError("");
        setFile(f);
    }
    if (file?.name.toLowerCase().endsWith(".pdf"))
        return (
            <PdfWorkspace
                strict={profile === "strict"}
                processingProfile={profile}
                file={file}
                onChooseAnotherFile={() => setFile(null)}
                officeEnabled={Boolean(onOfficeReview)}
                onOfficeReview={onOfficeReview}
                onSessionPdf={onSessionPdf}
            />
        );
    if (file?.name.toLowerCase().endsWith(".txt"))
        return <StrictText file={file} profile={profile} back={() => setFile(null)} />;
    if (file?.name.toLowerCase().endsWith(".zip"))
        return (
            <section className="flex min-h-0 flex-col">
                <button type="button" onClick={() => setFile(null)}>
                    Назад к загрузке
                </button>
                <BatchWorkspace profile={profile} initialFile={file} />
            </section>
        );
    if (file)
        return (
            <ConfirmedDocument
                profile={profile}
                file={file}
                onBack={() => setFile(null)}
                onReady={
                    onReady
                        ? (id) => {
                              setFile(null);
                              onReady(id);
                          }
                        : undefined
                }
            />
        );
    return (
        <section className="bg-content1 mx-auto my-6 w-full max-w-xl rounded-3xl p-6 shadow-sm">
            <h2 className="text-xl font-semibold">{label}</h2>
            <p className="my-3 text-sm">
                {profile === "strict"
                    ? "Каждый этап разбора запускается в новом контейнере. Для YAML и ZIP потребуется пароль от 12 символов."
                    : "Разбор выполняется в отдельном обработчике. Для YAML потребуется пароль от 8 символов."}
            </p>
            <label
                className={`grid cursor-pointer place-items-center gap-3 rounded-2xl border-2 border-dashed p-8 ${drag ? "border-accent bg-accent/10" : "border-default"}`}
                onDragOver={(e) => {
                    e.preventDefault();
                    highlight(true);
                }}
                onDragLeave={() => highlight(false)}
                onDrop={(e) => {
                    e.preventDefault();
                    choose(e.dataTransfer.files);
                }}
            >
                Перетащите документ или выберите файл
                <span>{accept.join(" · ")} · до 25 МиБ</span>
                <input
                    type="file"
                    accept={accept.join(",")}
                    onChange={(e) => {
                        choose(e.target.files);
                        e.target.value = "";
                    }}
                />
            </label>
            <p role="alert">{error}</p>
            <p className="mt-4 text-sm">
                TXT — UTF-8 до 1 МиБ. Чтобы восстановить документ, вернитесь к демаскировке. Пароль
                запрашивается автоматически.
            </p>
        </section>
    );
}

function StrictText({
    file,
    profile,
    back,
}: {
    file: File;
    profile: "strict" | "enhanced";
    back: () => void;
}) {
    const [result, setResult] = useState<{ text: string; keys: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    async function mask() {
        setBusy(true);
        setError("");
        try {
            setResult(
                await officeRequest("strict-text", {
                    method: "POST",
                    body: file,
                    headers: { "X-Processing-Profile": profile },
                }),
            );
        } catch {
            setError(
                "Обработка не выполнена. Проверьте кодировку UTF-8, размер TXT до 1 МиБ и доступность обработчика.",
            );
        } finally {
            setBusy(false);
        }
    }
    const bundle = result
        ? {
              result: new Blob([result.text]),
              resultName: "masked.txt",
              keys: new Blob([result.keys]),
              keysName: "keys.yaml",
          }
        : null;
    return (
        <section className="bg-content1 mx-auto my-6 w-full max-w-xl rounded-3xl p-6 shadow-sm">
            <h2 className="text-xl font-semibold">
                TXT · {profile === "strict" ? "Строгий" : "Повышенный"} профиль
            </h2>
            {(busy || result || error) && (
                <ProcessingProgress
                    stages={["Проверка", "Маскировка", "Выгрузка"]}
                    step={result ? 3 : 1}
                    label={
                        busy
                            ? "Маскируем TXT в изолированном обработчике"
                            : result
                              ? "Готово к скачиванию"
                              : "Обработка остановлена"
                    }
                    working={busy}
                    state={error ? "error" : "active"}
                />
            )}
            {result && bundle ? (
                <>
                    <textarea
                        className="my-4 h-64 w-full"
                        aria-label="Результат маскировки"
                        readOnly
                        value={result.text}
                    />
                    <div className="flex flex-wrap gap-4">
                        <button onClick={() => downloadArtifact(bundle.result, bundle.resultName)}>
                            Скачать TXT
                        </button>
                        {result.keys && (
                            <>
                                <button
                                    onClick={() => downloadArtifact(bundle.keys, bundle.keysName)}
                                >
                                    Скачать YAML
                                </button>
                                <button
                                    onClick={() => {
                                        const save = beginDownload();
                                        void createMaskedDownloadArchive(bundle)
                                            .then((blob) => save(blob, "masked.zip"))
                                            .catch(reportFailure);
                                    }}
                                >
                                    Скачать ZIP
                                </button>
                            </>
                        )}
                    </div>
                </>
            ) : (
                <button
                    className="bg-accent text-accent-foreground my-4 rounded-full px-4 py-2"
                    disabled={busy}
                    onClick={mask}
                >
                    {busy ? "Обработка…" : "Замаскировать TXT"}
                </button>
            )}
            <p role="alert">{error}</p>
            <button className="mt-4 underline" disabled={busy} onClick={back}>
                Выбрать другой файл
            </button>
        </section>
    );
}
