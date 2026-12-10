"use client";

import { Card, Tabs } from "@heroui/react";
import { Page, PageEdit, Table2Columns } from "iconoir-react";
import { useRef, useState } from "react";

import { Button } from "@/shared/ui/button";

export type PdfDestination = "pdf" | "docx" | "xlsx";

/** One PDF entry point; a destination is chosen before uploading the source. */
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
    function choose(files: File[]) {
        setDragging(false);
        const message = busy
            ? "Дождитесь завершения текущей обработки PDF."
            : unavailable
              ? "Это действие пока недоступно. Выберите доступное направление PDF."
              : files.length !== 1
                ? "Загрузите ровно один PDF. Несколько файлов не выбираются автоматически."
                : !/\.pdf$/i.test(files[0].name)
                  ? "Для этого действия нужен файл PDF."
                  : files[0].size === 0
                    ? "PDF пуст. Выберите другой файл."
                    : files[0].size > 25 * 1024 ** 2
                      ? "PDF больше 25 МиБ. Разделите документ и повторите загрузку."
                      : null;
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
                <Card.Title>Работа с PDF</Card.Title>
                <Card.Description>
                    Выберите, какой результат получить из скана, затем загрузите документ.
                </Card.Description>
            </Card.Header>
            <Card.Content className="flex min-w-0 flex-col gap-4">
                <Tabs
                    selectedKey={destination}
                    onSelectionChange={(key) => {
                        if (key === "pdf" || key === "docx" || key === "xlsx")
                            onDestinationChange(key);
                    }}
                >
                    <Tabs.ListContainer className="max-w-full">
                        <Tabs.List aria-label="Что сделать с PDF">
                            <Tabs.Tab id="pdf" className="gap-2 whitespace-nowrap">
                                <Page aria-hidden className="size-4 shrink-0" />
                                PDF <Tabs.Indicator />
                            </Tabs.Tab>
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
                <p className="text-muted text-sm">
                    PDF без пароля · до 25 МиБ и 40 страниц · обработка локальным OCR.
                </p>
                <p className="text-muted text-sm">
                    Перетащите один PDF в эту карточку или выберите его кнопкой.
                </p>
                {dragging ? (
                    <div className="editor-pane__dropzone pointer-events-none" aria-hidden>
                        Отпустите один PDF здесь
                    </div>
                ) : null}
                {error ? (
                    <p role="alert" className="text-danger text-sm">
                        {error}
                    </p>
                ) : null}
                <Button
                    className="w-fit"
                    isDisabled={unavailable || busy}
                    onPress={() => input.current?.click()}
                >
                    Выбрать PDF
                </Button>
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
