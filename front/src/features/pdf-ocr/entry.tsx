"use client";

import { Card, Tabs } from "@heroui/react";
import { Page, PageEdit, Table2Columns } from "iconoir-react";
import { useRef } from "react";

import { Button } from "@/shared/ui/button";

export type PdfDestination = "pdf" | "docx" | "xlsx";

/** One PDF entry point; a destination is chosen before uploading the source. */
export function PdfEntry({
    destination,
    onDestinationChange,
    onFile,
    wordReady = false,
    excelReady = false,
}: {
    destination: PdfDestination;
    onDestinationChange: (value: PdfDestination) => void;
    onFile: (file: File) => void;
    wordReady?: boolean;
    excelReady?: boolean;
}) {
    const input = useRef<HTMLInputElement>(null);
    const isWord = destination === "docx";
    const isExcel = destination === "xlsx";
    const isConversion = isWord || isExcel;
    const unavailable = (isWord && !wordReady) || (isExcel && !excelReady);
    return (
        <Card className="mx-auto w-full max-w-3xl">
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
                            : "Выберите типы данных, проверьте найденные области на страницах и добавьте пропущенные вручную. Только принятые области будут необратимо закрашены в новом PDF. Без YAML и восстановления."}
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
                <Button
                    className="w-fit"
                    isDisabled={unavailable}
                    onPress={() => input.current?.click()}
                >
                    Выбрать PDF
                </Button>
                <input
                    ref={input}
                    type="file"
                    accept=".pdf,application/pdf"
                    hidden
                    disabled={unavailable}
                    onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) onFile(file);
                    }}
                />
            </Card.Content>
        </Card>
    );
}
