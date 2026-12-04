"use client";

import { Button, Card, Chip, Disclosure } from "@heroui/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import type { AppMode } from "@/shared/ui/brand";

const GUIDE_DISPLAY_MS = 10_000;

export function WorkflowGuide({
    mode,
    enabled,
    renderHeader,
}: {
    mode: AppMode;
    enabled: boolean;
    renderHeader: (info: ReactNode) => ReactNode;
}) {
    const masking = mode === "mask";
    const [isExpanded, setIsExpanded] = useState(true);
    const timer = useRef<number | undefined>(undefined);

    const show = useCallback(() => {
        window.clearTimeout(timer.current);
        setIsExpanded(true);
        timer.current = window.setTimeout(() => setIsExpanded(false), GUIDE_DISPLAY_MS);
    }, []);

    useEffect(() => {
        if (!enabled) return;
        show();
        return () => window.clearTimeout(timer.current);
    }, [enabled, mode, show]);

    return (
        <Disclosure className="shrink-0" isExpanded={enabled && isExpanded}>
            {renderHeader(
                enabled ? (
                    <Button
                        slot="trigger"
                        size="sm"
                        variant="tertiary"
                        className="shrink-0"
                        onHoverStart={show}
                        onPress={show}
                    >
                        Info
                    </Button>
                ) : null,
            )}
            {enabled ? (
                <Disclosure.Content>
                    <div className="px-4 pt-4 pb-1">
                        <Card
                            className="w-fit max-w-xl gap-2 p-3"
                            role="region"
                            aria-label={masking ? "Сценарий маскировки" : "Сценарий демаскировки"}
                        >
                            <Card.Header className="flex flex-row flex-wrap items-center gap-x-3 gap-y-1">
                                <Chip size="sm" color="accent" variant="soft">
                                    {masking ? "СОЗДАНИЕ КОМПЛЕКТА" : "ВОССТАНОВЛЕНИЕ ДОКУМЕНТА"}
                                </Chip>
                                <Card.Title className="text-sm">
                                    {masking ? "Маскировка" : "Демаскировка"}
                                </Card.Title>
                            </Card.Header>
                            <Card.Content className="text-muted text-sm">
                                {masking
                                    ? "При обнаружении чувствительных данных получите обезличенный документ и отдельный YAML-файл с ключами для восстановления. Сохраните оба файла."
                                    : "Загрузите замаскированный документ вместе с соответствующим YAML-файлом ключей, чтобы восстановить исходный текст."}
                            </Card.Content>
                        </Card>
                    </div>
                </Disclosure.Content>
            ) : null}
        </Disclosure>
    );
}
