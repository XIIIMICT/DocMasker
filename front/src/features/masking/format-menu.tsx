"use client";

import { Button, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { Archive, Page, PageEdit, ScanQrCode, Table2Columns, Xmark } from "iconoir-react";
import { type ReactNode, type RefObject } from "react";

import type { PdfTarget } from "@/features/pdf/api";
import type { DragHandlers } from "@/shared/ui/pane-types";
import { UploadDropzone } from "@/shared/ui/upload-dropzone";

import type { DocumentFormat, PendingDocument } from "./document-formats";

const formats = [
    { id: "office", name: "Word / Excel", Icon: Table2Columns },
    { id: "batch", name: "ZIP · Пакет", Icon: Archive },
    { id: "pdf", name: "PDF · скан", Icon: ScanQrCode },
] as const;

export function FormatMenu({
    value,
    onChange,
    disabled,
}: {
    value: DocumentFormat;
    onChange: (format: DocumentFormat) => void;
    disabled: boolean;
}) {
    return (
        <ToggleButtonGroup
            className="format-menu"
            aria-label="Формат документа"
            selectionMode="single"
            isDisabled={disabled}
            selectedKeys={new Set([value])}
            onSelectionChange={(keys) => {
                const next = formats.find(({ id }) => keys.has(id));
                if (next) onChange(next.id);
            }}
        >
            {formats.map(({ id, name, Icon }) => (
                <ToggleButton id={id} key={id} aria-label={name}>
                    <Icon aria-hidden="true" />
                    <span>
                        {name}
                        {id === "office" ? <small>.docx, .rtf, .xlsx, .xlsm, .txt</small> : null}
                    </span>
                </ToggleButton>
            ))}
        </ToggleButtonGroup>
    );
}

const destinations = [
    {
        id: "pdf",
        title: "PDF",
        Icon: ScanQrCode,
        description: "Замаскировать области на страницах скана и сохранить PDF.",
    },
    {
        id: "docx",
        title: "Word",
        Icon: PageEdit,
        description: "Распознать текст со скана для редактирования в Word.",
    },
    {
        id: "xlsx",
        title: "Excel",
        Icon: Table2Columns,
        description: "Распознать таблицы со скана для редактирования в Excel.",
    },
] as const;

function PdfDestinations({
    value,
    onChange,
}: {
    value: PdfTarget;
    onChange: (value: PdfTarget) => void;
}) {
    const target = destinations.find((item) => item.id === value) ?? destinations[0];
    return (
        <>
            <ToggleButtonGroup
                aria-label="Результат PDF"
                selectionMode="single"
                selectedKeys={new Set([target.id])}
                onSelectionChange={(keys) => {
                    const next = destinations.find(({ id }) => keys.has(id));
                    if (next) onChange(next.id);
                }}
            >
                {destinations.map(({ id, title, Icon }) => (
                    <ToggleButton key={id} id={id}>
                        <Icon aria-hidden />
                        {title}
                    </ToggleButton>
                ))}
            </ToggleButtonGroup>
            <p>{target.description}</p>
        </>
    );
}

/** Format-specific entry points share the current workspace layout. */
export function FormatEntry({
    format,
    preview,
    error,
    drag,
    choose,
    remove,
    back,
    profileAction,
    batchReport,
    pdfTarget = "pdf",
    onPdfTargetChange,
    pdfResume,
    onAnalyze,
    analyzeRef,
    available = false,
    busy = false,
}: {
    format: DocumentFormat;
    preview: PendingDocument | undefined;
    error: string | null;
    drag: DragHandlers;
    choose: () => void;
    remove: () => void;
    back: () => void;
    profileAction?: ReactNode;
    batchReport?: ReactNode;
    pdfTarget?: PdfTarget;
    onPdfTargetChange?: (value: PdfTarget) => void;
    pdfResume?: ReactNode;
    onAnalyze?: () => void;
    analyzeRef?: RefObject<HTMLButtonElement | null>;
    available?: boolean;
    busy?: boolean;
}) {
    const { dragging, ...events } = drag;
    const office = format === "office" && !!preview;
    const pdf = format === "pdf";
    const batch = format === "batch";
    const name = pdf ? "PDF" : batch ? "ZIP" : preview?.extension.toUpperCase();
    const Icon = pdf ? ScanQrCode : batch ? Archive : Page;
    const title = pdf ? "Работа с PDF" : batch ? "Пакет документов" : "Документ " + name;
    return (
        <div className="format-entry" {...events}>
            <section aria-labelledby="format-title">
                <h1 id="format-title">
                    <Icon aria-hidden />
                    {title}
                </h1>
                {pdf ? (
                    <PdfDestinations value={pdfTarget} onChange={onPdfTargetChange ?? (() => {})} />
                ) : null}
                {office ? (
                    <>
                        {profileAction}
                        <p className="format-entry__note" role="status">
                            {preview.extension === "rtf"
                                ? "Растровые изображения будут удалены. Результат сохранится как DOCX."
                                : "Названия листов не проверяются. Формулы пересчитываются в Excel."}
                            {preview.extension === "xlsm"
                                ? " Макросы будут удалены из результата, но сохранятся в восстановленном оригинале."
                                : ""}
                            {!available ? " Обработка этого формата сейчас недоступна." : ""}
                        </p>
                    </>
                ) : batch ? (
                    <>
                        {profileAction}
                        <p className="format-entry__note" role="status">
                            Архив будет проверен, а каждый поддерживаемый файл появится отдельным
                            заданием в очереди. Неподдерживаемые файлы будут пропущены.
                        </p>
                    </>
                ) : pdf ? (
                    <>
                        {profileAction}
                        <p className="format-entry__note" role="status">
                            OCR может пропустить данные. Проверяйте все страницы и найденные
                            области.
                        </p>
                        {pdfResume}
                    </>
                ) : (
                    <p className="format-entry__note" role="status">
                        Выберите документ для проверки и маскирования.
                    </p>
                )}
                <UploadDropzone
                    label={
                        pdf
                            ? "Перетащите PDF сюда"
                            : batch
                              ? "Перетащите ZIP сюда"
                              : "Перетащите документ сюда"
                    }
                    description={
                        pdf
                            ? "Один PDF · до 25 МиБ"
                            : batch
                              ? "Один ZIP с документами Office · до 20 МиБ"
                              : preview?.extension === "rtf"
                                ? "Один RTF · до 8 МиБ"
                                : "Один документ Office · до 25 МиБ"
                    }
                    buttonLabel={preview ? "Выбрать другой файл" : "Выбрать " + name}
                    dragging={dragging}
                    onChoose={choose}
                    files={preview ? [preview] : []}
                />
                {error ? (
                    <p className="format-entry__error" role="alert">
                        {error}
                    </p>
                ) : null}
                <div className="format-entry__actions">
                    {(office || (batch && preview) || (pdf && preview)) && onAnalyze ? (
                        <Button
                            ref={analyzeRef}
                            isDisabled={busy || !available}
                            onPress={() => onAnalyze()}
                        >
                            {batch
                                ? "Начать обработку"
                                : pdf
                                  ? "Начать распознавание"
                                  : "Начать анализ"}
                        </Button>
                    ) : null}
                    <Button variant="tertiary" onPress={back}>
                        К документам и тексту
                    </Button>
                    {preview ? (
                        <Button variant="ghost" onPress={remove}>
                            <Xmark aria-hidden />
                            Убрать файл
                        </Button>
                    ) : null}
                </div>
                {batch ? batchReport : null}
            </section>
        </div>
    );
}
