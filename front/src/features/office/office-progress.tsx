import { maskingStages, ProcessingProgress } from "@/shared/ui/processing-progress";

import { statusLabel, type OfficeProcessing } from "./api";

export function OfficeProgress({
    status,
    processing,
    remaining,
    compact,
}: {
    status: string;
    processing?: OfficeProcessing | null;
    remaining?: number;
    compact?: boolean;
}) {
    const working = status === "processing" || status === "read";
    const finishing = processing?.operation === "confirm";
    const step =
        status === "confirmed"
            ? 4
            : status === "ready"
              ? 2
              : finishing
                ? 3
                : processing?.phase === "detection" || processing?.phase === "archive"
                  ? 1
                  : 0;
    const label = working
        ? finishing
            ? processing?.phase === "archive"
                ? "Готовим файл и ключ"
                : "Формируем документ"
            : step === 1
              ? "Ищем данные"
              : "Проверяем файл"
        : status === "ready" && remaining !== undefined && remaining > 0
          ? `Осталось проверить ${remaining}`
          : (statusLabel[status] ?? "Ожидает обработки");
    const state =
        status === "ready"
            ? "review"
            : status === "error"
              ? "error"
              : working || status === "confirmed"
                ? "active"
                : "waiting";

    return (
        <ProcessingProgress
            stages={maskingStages}
            step={step}
            label={label}
            working={working}
            state={state}
            compact={compact}
        />
    );
}
