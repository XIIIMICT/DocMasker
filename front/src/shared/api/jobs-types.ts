/** The 202 body returned by the backend when an input is handled as a job. */
export interface JobAccepted {
    job_id: string;
    status: string;
    status_url: string;
    result_url: string;
}

/** Client-visible job state (safe metadata only — no PII). */
export interface JobStatus {
    job_id: string;
    status:
        | "staging"
        | "queued"
        | "running"
        | "cancelling"
        | "succeeded"
        | "failed"
        | "cancelled"
        | "expired";
    phase: string;
    progress: number;
    attempt: number;
    error_code: string | null;
    cancel_requested: boolean;
    created_at: number | null;
    finished_at: number | null;
    result_url: string | null;
}

export class JobFailedError extends Error {
    constructor(public readonly code: string) {
        super(
            code === "invalid_keys"
                ? "Ключ повреждён или не соответствует документу. Выберите его собственный ключ восстановления."
                : code === "pdf_keys_mismatch"
                  ? "Ключи не подходят к этому PDF: файл изменён или выбран другой документ."
                  : code === "pdf_invalid_keys"
                    ? "Ключи PDF или ZIP повреждены, не поддерживаются либо относятся к другому формату. Нужна пара обратимого PDF и его YAML."
                    : code === "pdf_recovery_limit"
                      ? "Превышен лимит обратимого PDF: 160 млн пикселей страниц, 2 млн пикселей масок, 1000 областей и 16 МиБ YAML. Разделите документ или уменьшите области."
                      : code === "cancelled"
                        ? "Задание отменено."
                        : code === "expired"
                          ? "Срок хранения результата истёк."
                          : code === "pdf_page_limit"
                            ? "Допускается от 1 до 40 страниц PDF. Разделите документ на части и повторите загрузку."
                            : code === "pdf_time_limit"
                              ? "Распознавание PDF превысило допустимое время обработки — 15 минут. Файл остаётся в этом окне."
                              : "Не удалось обработать задание. Попробуйте ещё раз.",
        );
    }
}

/** A completed job's result archive, unpacked into named Blobs. */
export interface JobResult {
    entries: Map<string, Blob>;
    /** The first entry with the given extension, or null. */
    entry(extension: string): Blob | null;
    /** Parse the JSON result of a text job. */
    json<T>(): Promise<T>;
}
