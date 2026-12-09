"use client";

import { Checkbox, CheckboxGroup, Description, Label } from "@heroui/react";
import { useEffect, useState } from "react";

import type { ReviewTypeCatalogue } from "@/shared/api/review-types";
import { Button } from "@/shared/ui/button";

/** Each document format owns its server catalogue and its original defaults. */
export function ReviewTypePicker({
    format,
    value,
    onChange,
}: {
    format: "docx" | "xlsx" | "pdf";
    value: string[] | undefined;
    onChange: (labels: string[]) => void;
}) {
    const [catalogue, setCatalogue] = useState<ReviewTypeCatalogue | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        void fetch(
            format === "pdf" ? "/api/pdf-review-types" : `/api/review-types?format=${format}`,
            { signal: controller.signal },
        )
            .then(async (response) => {
                if (!response.ok) throw new Error("Не удалось загрузить доступные типы данных.");
                return response.json() as Promise<ReviewTypeCatalogue>;
            })
            .then(setCatalogue)
            .catch((cause) => {
                if (!controller.signal.aborted) setError(cause.message);
            });
        return () => controller.abort();
    }, [format]);
    useEffect(() => {
        if (catalogue && value === undefined) onChange(catalogue.default_types);
    }, [catalogue, value, onChange]);
    if (error)
        return (
            <p role="alert" className="text-danger text-sm">
                {error}
            </p>
        );
    if (!catalogue)
        return (
            <p role="status" className="text-muted text-sm">
                Загружаем типы данных…
            </p>
        );
    const chosen = value ?? [];
    const personal = catalogue.labels
        .filter((item) => catalogue.personal_types.includes(item.id))
        .map((item) => item.title)
        .join(", ");
    return (
        <section aria-label="Что маскировать?" className="flex w-full min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-wrap gap-2">
                <Button
                    size="sm"
                    variant="tertiary"
                    onPress={() => onChange(catalogue.labels.map((item) => item.id))}
                >
                    Всё
                </Button>
                <Button
                    size="sm"
                    variant="tertiary"
                    onPress={() => onChange(catalogue.personal_types)}
                >
                    Персональные данные
                </Button>
                <Button size="sm" variant="ghost" onPress={() => onChange(catalogue.default_types)}>
                    Исходный выбор
                </Button>
                <Button size="sm" variant="ghost" onPress={() => onChange([])}>
                    Снять всё
                </Button>
            </div>
            <CheckboxGroup value={chosen} onChange={onChange} className="min-w-0 gap-2">
                <Label>Что маскировать?</Label>
                <Description>
                    Выбор типов не принимает находки. Каждый найденный фрагмент нужно проверить.
                </Description>
                <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-x-4 gap-y-2">
                    {catalogue.labels.map((item) => (
                        <Checkbox key={item.id} value={item.id} className="min-w-0">
                            <Checkbox.Content className="w-full min-w-0 items-start">
                                <Checkbox.Control className="shrink-0">
                                    <Checkbox.Indicator />
                                </Checkbox.Control>
                                <Label className="min-w-0 break-words whitespace-normal">
                                    {item.title}
                                </Label>
                            </Checkbox.Content>
                        </Checkbox>
                    ))}
                </div>
            </CheckboxGroup>
            <p className="text-muted text-xs">
                Персональные данные: {personal}. Организации и суммы не включены в этот набор.
            </p>
            {format === "xlsx" ? (
                <p className="text-foreground text-sm">
                    YAML содержит исходные данные для восстановления. Не передавайте его вместе с
                    замаскированным XLSX
                </p>
            ) : null}
            {chosen.length === 0 ? (
                <p role="status" className="text-warning text-sm">
                    Выберите хотя бы один тип, чтобы начать анализ.
                </p>
            ) : null}
            {format === "xlsx" && chosen.includes("organization") ? (
                <p className="text-warning text-sm">
                    Названия листов Excel не проверяются и не меняются.
                </p>
            ) : null}
        </section>
    );
}
