"use client";

import { Button, Card, Tabs } from "@heroui/react";
import { useRef, useState } from "react";

import { Scan as Page, PageEdit, Table2Columns } from "@/shared/ui/icons";
import { UploadDropzone } from "@/shared/ui/upload-dropzone";

export type PdfDestination = "pdf" | "docx" | "xlsx";

export function pdfFileError(file: File): string | null {
    if (!/\.pdf$/i.test(file.name)) return "Для этого действия нужен файл PDF.";
    if (!file.size) return "PDF пуст. Выберите другой файл.";
    if (file.size > 25 * 1024 ** 2)
        return "PDF больше 25 МиБ. Разделите документ и повторите загрузку.";
    return null;
}

/** PDF redaction is the default; Office conversion opens its own choices. */
export function PdfEntry({
    destination,
    onDestinationChange,
    onFile,
    wordReady = false,
    excelReady = false,
    busy = false,
}: {
    destination: PdfDestination;
    onDestinationChange: (value: PdfDestination) => void;
    onFile: (file: File) => void;
    wordReady?: boolean;
    excelReady?: boolean;
    busy?: boolean;
}) {
    const input = useRef<HTMLInputElement>(null);
    const [error, setError] = useState<string | null>(null);
    const [dragging, setDragging] = useState(false);
    const isWord = destination === "docx";
    const isExcel = destination === "xlsx";
    const isConversion = isWord || isExcel;
    const unavailable = (isWord && !wordReady) || (isExcel && !excelReady);
    function changeDestination(next: PdfDestination) {
        setError(null);
        onDestinationChange(next);
    }
    function choose(files: File[]) {
        setDragging(false);
        const message = busy
            ? "Дождитесь завершения текущей обработки PDF."
            : unavailable
              ? "Это действие пока недоступно. Выберите доступное направление PDF."
              : files.length !== 1
                ? "Загрузите ровно один PDF. Несколько файлов не выбираются автоматически."
                : pdfFileError(files[0]);
        setError(message);
        if (!message) onFile(files[0]);
    }
    return (
        <Card
            className={`relative mx-auto w-full max-w-3xl ${dragging ? "editor-pane--dragging" : ""}`}
            data-testid="pdf-entry-drop"
            onDragOverCapture={(event) => {
                if (Array.from(event.dataTransfer.types).includes("Files")) {
                    event.preventDefault();
                    event.stopPropagation();
                    setDragging(true);
                }
            }}
            onDragLeaveCapture={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                    setDragging(false);
            }}
            onDropCapture={(event) => {
                if (
                    Array.from(event.dataTransfer.types).includes("Files") ||
                    event.dataTransfer.files.length
                ) {
                    event.preventDefault();
                    event.stopPropagation();
                    choose(Array.from(event.dataTransfer.files));
                }
            }}
        >
            <Card.Header>
                <Page aria-hidden className="text-accent size-7" />
                <Card.Title>
                    {isConversion ? "Распознавание скана для Word или Excel" : "Работа с PDF"}
                </Card.Title>
            </Card.Header>
            <Card.Content className="flex min-w-0 flex-col gap-4">
                {isConversion ? (
                    <Tabs
                        selectedKey={destination}
                        onSelectionChange={(key) => {
                            if (key === "docx" || key === "xlsx") changeDestination(key);
                        }}
                    >
                        <Tabs.ListContainer className="max-w-full">
                            <Tabs.List aria-label="Формат после распознавания">
                                <Tabs.Tab id="docx" className="gap-2 whitespace-nowrap">
                                    <PageEdit aria-hidden className="size-4 shrink-0" />
                                    Word + YAML <Tabs.Indicator />
                                </Tabs.Tab>
                                <Tabs.Tab id="xlsx" className="gap-2 whitespace-nowrap">
                                    <Table2Columns aria-hidden className="size-4 shrink-0" />
                                    Excel + YAML <Tabs.Indicator />
                                </Tabs.Tab>
                            </Tabs.List>
                        </Tabs.ListContainer>
                    </Tabs>
                ) : null}
                <div
                    className="flex flex-col gap-2"
                    role="region"
                    aria-label="Выбранное действие PDF"
                >
                    <h2 className="font-medium">
                        {isConversion
                            ? `Распознать в ${isWord ? "Word" : "Excel"} и замаскировать`
                            : "Замаскировать и сохранить PDF"}
                    </h2>
                    <p className="text-sm">
                        {isConversion
                            ? `Сверьте распознанный текст со сканом, исправьте ошибки OCR, затем перейдите к обычной проверке ${isWord ? "Word" : "Excel"}. Результат — ${isWord ? "DOCX" : "XLSX"} и отдельный YAML для восстановления распознанного текста.`
                            : "Выберите типы данных, проверьте найденные области и добавьте пропущенные вручную. По умолчанию PDF необратим; перед выгрузкой можно явно выбрать отдельные ключи восстановления пикселей."}
                    </p>
                    {isConversion ? (
                        <p className="text-muted text-sm">
                            Исходный скан и его точная вёрстка по YAML не восстанавливаются.
                        </p>
                    ) : null}
                    {unavailable ? (
                        <p role="status" className="text-muted text-sm">
                            PDF → {isWord ? "Word" : "Excel"} разрабатывается отдельно. Загрузка для
                            этого действия станет доступна после проверки MVP.
                        </p>
                    ) : null}
                </div>
                <UploadDropzone
                    label="Перетащите PDF сюда"
                    description="Один PDF без пароля · до 25 МиБ и 40 страниц · локальный OCR"
                    buttonLabel="Выбрать PDF"
                    onChoose={() => input.current?.click()}
                    dragging={dragging}
                    disabled={unavailable || busy}
                />
                {error ? (
                    <p role="alert" className="text-danger text-sm">
                        {error}
                    </p>
                ) : null}
                {isConversion || wordReady || excelReady ? (
                    <Button
                        variant="tertiary"
                        className="self-start text-left whitespace-normal"
                        isDisabled={busy}
                        onPress={() =>
                            changeDestination(isConversion ? "pdf" : wordReady ? "docx" : "xlsx")
                        }
                    >
                        {isConversion
                            ? "Вернуться к маскировке PDF"
                            : "Распознать скан в Word или Excel"}
                    </Button>
                ) : null}
                <input
                    ref={input}
                    type="file"
                    accept=".pdf,application/pdf"
                    hidden
                    disabled={unavailable || busy}
                    onChange={(event) => {
                        if (event.target.files?.length) choose(Array.from(event.target.files));
                        event.target.value = "";
                    }}
                />
            </Card.Content>
        </Card>
    );
}
