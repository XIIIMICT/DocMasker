import type { JobAccepted } from "@/shared/api/jobs-types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Fixed operator messages only: never echo upstream HTML, detail or document values. */
export class PdfRequestError extends Error {
    constructor(
        public readonly status: number,
        requestId: string | null = null,
        uploadLimitConfirmed = false,
    ) {
        const detail =
            status === 401
                ? "Сессия входа истекла. Войдите заново в отдельной вкладке и повторите запуск."
                : status === 429
                  ? "Другой PDF ещё обрабатывается. Дождитесь завершения и повторите."
                  : status === 413
                    ? uploadLimitConfirmed
                        ? "Сервер отклонил загрузку по размеру. Допустимый размер PDF — до 25 МиБ."
                        : "Загрузку отклонил промежуточный сервер по размеру. Если PDF не больше 25 МиБ, сообщите администратору."
                    : status === 415
                      ? "Сервер не распознал формат загрузки. Выберите PDF без пароля."
                      : status >= 500
                        ? "Сервис обработки PDF временно недоступен. Повторите запуск."
                        : status === 403
                          ? "Нет доступа к обработке PDF. Проверьте вход."
                          : status === 202 || status === 200
                            ? "Сервер вернул некорректный ответ вместо задания распознавания. Повторите запуск."
                            : "Сервер не принял запрос распознавания PDF. Повторите запуск.";
        super(
            `${detail} Файл остаётся в этом окне. (HTTP ${status})${requestId ? ` Код обращения: ${requestId}.` : ""}`,
        );
        this.name = "PdfRequestError";
    }
}

export async function pdfResponseFailure(response: Response): Promise<PdfRequestError> {
    const body: unknown = response.headers.get("Content-Type")?.includes("application/json")
        ? await response.json().catch(() => null)
        : null;
    const value = body && typeof body === "object" && "request_id" in body ? body.request_id : null;
    const header = response.headers.get("X-Request-ID");
    const id =
        typeof value === "string" && UUID.test(value)
            ? value
            : header && UUID.test(header)
              ? header
              : null;
    const uploadLimitConfirmed =
        !!body && typeof body === "object" && "code" in body && body.code === "pdf_upload_limit";
    return new PdfRequestError(response.status, id, uploadLimitConfirmed);
}

export async function parsePdfAccepted(response: Response): Promise<JobAccepted> {
    if (response.status !== 202) throw await pdfResponseFailure(response);
    const body = (await response.json().catch(() => null)) as JobAccepted | null;
    if (
        !body ||
        typeof body.job_id !== "string" ||
        !UUID.test(body.job_id) ||
        !["staging", "queued", "running", "cancelling", "succeeded"].includes(body.status) ||
        body.status_url !== `/api/jobs/${body.job_id}` ||
        body.result_url !== `/api/jobs/${body.job_id}/result`
    )
        throw new PdfRequestError(response.status);
    return body;
}
