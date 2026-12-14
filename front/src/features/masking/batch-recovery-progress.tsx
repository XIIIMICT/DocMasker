import { Button } from "@/shared/ui/button";
import { ProcessingProgress, restoreStages } from "@/shared/ui/processing-progress";

import type { RecoveryBatch } from "./recovery-upload";

export type BatchRecoveryState = {
    steps: Record<string, number>;
    failure?: { number?: string; reason?: string; detail: string };
};

export async function readBatchRecovery(
    body: ReadableStream<Uint8Array>,
    onUpdate: (state: BatchRecoveryState) => void,
): Promise<Blob> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const state: BatchRecoveryState = { steps: {} };
    const parts: BlobPart[] = [];
    let header = "";
    let receiving = false;
    let complete = false;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            let offset = 0;
            while (!receiving && offset < value.length) {
                const end = value.indexOf(10, offset);
                const bytes = value.subarray(offset, end < 0 ? undefined : end);
                if (header.length + bytes.length > 4096)
                    throw new Error("Не удалось прочитать статус пакета.");
                header += decoder.decode(bytes, { stream: end < 0 });
                if (end < 0) break;
                offset = end + 1;
                const event = JSON.parse(header);
                header = "";
                if (event.type === "result") receiving = true;
                else if (
                    event.type === "progress" &&
                    /^[0-9]{3}$/.test(event.number) &&
                    Number.isInteger(event.step) &&
                    event.step >= 0 &&
                    event.step <= 4
                ) {
                    state.steps[event.number] = event.step;
                    onUpdate({ steps: { ...state.steps } });
                } else if (event.type === "error") {
                    state.failure = {
                        number: event.number,
                        reason: event.reason,
                        detail: event.detail,
                    };
                    onUpdate({ ...state, steps: { ...state.steps } });
                    throw new Error(event.detail);
                }
            }
            if (receiving && offset < value.length)
                parts.push(new Uint8Array(value.subarray(offset)));
        }
        if (!receiving || !parts.length)
            throw new Error("Пакет не получен. Повторите восстановление.");
        complete = true;
        return new Blob(parts, { type: "application/zip" });
    } finally {
        if (!complete) await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}

export function BatchRecoveryProgress({
    batch,
    progress,
    busy,
    replaceKey,
}: {
    batch: RecoveryBatch;
    progress: BatchRecoveryState;
    busy: boolean;
    replaceKey?: (number: string, key: File) => void;
}) {
    return (
        <section className="bg-surface space-y-2 rounded-xl p-3" aria-label="Восстановление пакета">
            <ul className="space-y-1">
                {batch.documents.map(({ name }) => {
                    const number = name.slice(9, 12);
                    const step = progress.steps[number];
                    const error =
                        progress.failure?.number === number ? progress.failure : undefined;
                    const working = busy && step !== undefined && step < 4;
                    const label = error
                        ? error.detail
                        : step === 4
                          ? "Восстановлен"
                          : working
                            ? [
                                  "Проверяем пару",
                                  "Проверяем ключ и восстанавливаем",
                                  "Восстанавливаем",
                                  "Добавляем в ZIP",
                              ][step]
                            : "В очереди";
                    return (
                        <li
                            key={name}
                            className={`grid gap-1 rounded-lg p-2 sm:grid-cols-[minmax(7rem,1fr)_minmax(10rem,2fr)] ${error ? "bg-danger/10" : ""}`}
                        >
                            <span className="text-sm break-all">{name}</span>
                            <ProcessingProgress
                                stages={restoreStages}
                                step={step ?? 0}
                                label={label}
                                working={working}
                                state={
                                    error ? "error" : working || step === 4 ? "active" : "waiting"
                                }
                                compact
                            />
                            {error?.reason === "mismatched_pair" && replaceKey && (
                                <label className="text-accent w-fit cursor-pointer text-sm underline">
                                    Выбрать другой ключ
                                    <input
                                        type="file"
                                        accept=".yaml,.yml"
                                        className="sr-only"
                                        aria-label={`Выбрать другой ключ для ${name}`}
                                        onChange={(event) => {
                                            const key = event.target.files?.[0];
                                            event.target.value = "";
                                            if (key) replaceKey(number, key);
                                        }}
                                    />
                                </label>
                            )}
                            {error && (
                                <Button size="sm" variant="tertiary" isDisabled className="w-fit">
                                    Скачать ZIP
                                </Button>
                            )}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
