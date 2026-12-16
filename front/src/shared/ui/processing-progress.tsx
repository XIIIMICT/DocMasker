import { Label, ProgressBar } from "@heroui/react";

export const maskingStages = ["Проверка", "Анализ", "Рецензия", "Выгрузка"];
export const scanStages = ["Проверка", "Распознавание", "Рецензия", "Выгрузка"];
export const restoreStages = ["Проверка", "Ключ", "Восстановление", "Сборка"];

export type ProcessingSnapshot = { phase: string; progress: number };

export function ProcessingProgress({
    stages,
    step,
    label,
    value,
    working = false,
    state = "active",
    compact = false,
}: {
    stages: string[];
    step: number;
    label: string;
    value?: number;
    working?: boolean;
    state?: "active" | "review" | "error" | "waiting";
    compact?: boolean;
}) {
    const measured =
        value !== undefined && Number.isFinite(value) && value >= 0 && value <= 100
            ? value
            : undefined;
    return (
        <div className={compact ? "min-w-24 space-y-1" : "bg-surface space-y-3 rounded-xl p-3"}>
            <ol className={compact ? "flex gap-1.5" : "flex"} aria-label="Этапы обработки">
                {stages.map((name, index) => {
                    const done = index < step;
                    const current = index === step && state !== "waiting";
                    const colour = done
                        ? "bg-success"
                        : !current
                          ? "bg-default"
                          : state === "error"
                            ? "bg-danger"
                            : state === "review"
                              ? "bg-warning"
                              : "bg-accent";
                    return (
                        <li
                            key={name}
                            className={`relative min-w-0 flex-1 ${compact ? "" : "text-center"}`}
                            aria-current={current ? "step" : undefined}
                        >
                            {compact ? (
                                <div
                                    className={`h-1.5 rounded-full ${colour}`}
                                    aria-hidden="true"
                                />
                            ) : (
                                <>
                                    {index < stages.length - 1 && (
                                        <span
                                            aria-hidden="true"
                                            className={`absolute top-3 left-1/2 h-0.5 w-full ${done ? "bg-success" : "bg-default"}`}
                                        />
                                    )}
                                    <span
                                        aria-hidden="true"
                                        className={`relative z-10 mx-auto grid size-6 place-items-center rounded-full border-2 text-xs font-semibold ${done ? "border-success bg-success text-white" : current ? `${colour} border-current text-white` : "border-default bg-surface"}`}
                                    >
                                        {done
                                            ? "✓"
                                            : current
                                              ? state === "error"
                                                  ? "×"
                                                  : state === "review"
                                                    ? "!"
                                                    : "•"
                                              : null}
                                    </span>
                                </>
                            )}
                            <span
                                className={
                                    compact
                                        ? "sr-only"
                                        : `mt-1 block px-0.5 text-xs break-words ${current ? "font-semibold" : "text-muted"}`
                                }
                            >
                                {name}
                            </span>
                        </li>
                    );
                })}
            </ol>
            {working ? (
                <ProgressBar
                    size="sm"
                    className="w-full"
                    value={measured}
                    isIndeterminate={measured === undefined}
                >
                    <Label>{label}</Label>
                    {measured !== undefined && <ProgressBar.Output />}
                    <ProgressBar.Track>
                        <ProgressBar.Fill />
                    </ProgressBar.Track>
                </ProgressBar>
            ) : (
                <p
                    className={
                        state === "error"
                            ? "text-danger text-sm"
                            : state === "review"
                              ? "text-warning text-sm"
                              : "text-muted text-sm"
                    }
                >
                    {label}
                </p>
            )}
        </div>
    );
}
