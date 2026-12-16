"use client";
import { useState } from "react";

import { BatchWorkspace } from "@/features/office/batch-workspace";
import { ConfirmedDocument } from "@/features/office/confirmed-document";
import type { CurrentPdf } from "@/features/office/session-documents";
import { PdfWorkspace } from "@/features/pdf-ocr/workspace";

export function StrictOffice({
    rtf,
    pdf,
    xlsm = false,
    batch = false,
    profile = "strict",
    onReady,
    onOfficeReview,
    onSessionPdf,
    onFileActiveChange,
    onTextFile,
}: {
    rtf: boolean;
    pdf: boolean;
    xlsm?: boolean;
    batch?: boolean;
    profile?: "strict" | "enhanced";
    onReady?: (id: string) => void;
    onOfficeReview?: (id: string) => void;
    onSessionPdf?: (pdf: CurrentPdf | null) => void;
    onFileActiveChange?: (active: boolean) => void;
    onTextFile: (file: File) => void;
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
    function changeFile(next: File | null) {
        setFile(next);
        onFileActiveChange?.(next !== null);
    }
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
        if (f.name.toLowerCase().endsWith(".txt")) {
            onTextFile(f);
            return;
        }
        changeFile(f);
    }
    if (file?.name.toLowerCase().endsWith(".pdf"))
        return (
            <PdfWorkspace
                strict={profile === "strict"}
                processingProfile={profile}
                file={file}
                onChooseAnotherFile={() => changeFile(null)}
                officeEnabled={Boolean(onOfficeReview)}
                batchEnabled={batch}
                onOfficeReview={onOfficeReview}
                onSessionPdf={onSessionPdf}
            />
        );
    if (file?.name.toLowerCase().endsWith(".zip"))
        return (
            <section className="flex min-h-0 flex-col">
                <button type="button" onClick={() => changeFile(null)}>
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
                onBack={() => changeFile(null)}
                onReady={
                    onReady
                        ? (id) => {
                              changeFile(null);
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
