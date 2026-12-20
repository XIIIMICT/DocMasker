import { Button } from "@heroui/react";

import type { BatchAccepted } from "@/shared/api/generated/openapi";

export function BatchReport({
    report,
    onQueue,
    onOpen,
}: {
    report: BatchAccepted;
    onQueue: () => void;
    onOpen: (id: string) => Promise<boolean>;
}) {
    const accepted = report.items.filter((item) => item.status === "accepted").length;
    const skipped = report.items.filter((item) => item.status === "skipped").length;
    const failed = report.items.filter((item) => item.status === "error").length;
    return (
        <section className="batch-report" aria-label="Результат загрузки пакета">
            <h2>Результат загрузки пакета</h2>
            <p role="status">
                В очереди: {accepted} · Пропущено: {skipped} · Ошибок: {failed}
            </p>
            <ul>
                {report.items.map((item) => (
                    <li key={item.index}>
                        <span>
                            <strong>{item.name}</strong> · {item.detail ?? "Добавлен в очередь"}
                        </span>
                        {item.id ? (
                            <Button
                                size="sm"
                                variant="tertiary"
                                onPress={() => {
                                    if (item.id) void onOpen(item.id);
                                }}
                            >
                                Открыть
                            </Button>
                        ) : null}
                    </li>
                ))}
            </ul>
            {accepted ? (
                <Button variant="secondary" onPress={onQueue}>
                    Перейти в очередь
                </Button>
            ) : null}
        </section>
    );
}
