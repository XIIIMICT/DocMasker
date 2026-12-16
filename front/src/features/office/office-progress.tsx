import { maskingStages, ProcessingProgress } from "@/shared/ui/processing-progress";

import { officeFailureMessage, statusLabel, type OfficeProcessing } from "./api";

export function OfficeProgress({
    status,
    processing,
    remaining,
    compact,
    errorCode,
}: {
    status: string;
    processing?: OfficeProcessing | null;
    remaining?: number;
    compact?: boolean;
    errorCode?: string | null;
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

    const progress = (
        <ProcessingProgress
            stages={maskingStages}
            step={step}
            label={label}
            working={working}
            state={state}
            compact={compact}
        />
    );
    return status === "error" && errorCode !== undefined ? (
        <>
            {progress}
            <p className="text-danger text-sm">{officeFailureMessage(errorCode)}</p>
        </>
    ) : (
        progress
    );
}
