import type { SheetPreview } from "@/features/masking/xlsx-review-data";
import type { ReviewCandidate } from "@/shared/api/docx-review";

export type OfficeFeatures = {
    synthetic_only?: boolean;
    confirmation: boolean;
    original_recovery: boolean;
    batch: boolean;
    rtf: boolean;
    xlsm: boolean;
};
export type OfficeDecision = ReviewCandidate & {
    accepted: boolean;
    review_kind?: "automatic" | "manual";
};
export type OfficeBlock = {
    part: string;
    category: string;
    container_index: number;
    paragraph_index: number | null;
    text: string;
};
export type OfficeDocument = {
    id: string;
    kind: string;
    state: string;
    revision: number;
    filename: string;
    bytes: number;
    selected_types: string[];
    expires_at: string;
    error_code: string | null;
    locations?: { sheet_index: number; cell: string }[];
    decisions: OfficeDecision[];
    review: { proposals: ReviewCandidate[]; blocks: OfficeBlock[]; sheets?: SheetPreview[] } | null;
};
export const statusLabel: Record<string, string> = {
    found: "Найден",
    queued: "В очереди",
    processing: "Обрабатывается",
    read: "Прочитан",
    ready: "Готов к проверке",
    confirmed: "Подтверждён",
    error: "Ошибка",
    skipped: "Пропущен",
    cancelled: "Отменён",
};
/** Fixed operator messages only; never interpolate an untrusted parser message. */
export function officeFailureMessage(code: string | null): string {
    const messages: Record<string, string> = {
        invalid_document:
            "Файл повреждён или его содержимое не соответствует поддерживаемому формату.",
        unsupported_content:
            "В документе есть части, которые этот режим не может безопасно сохранить и проверить.",
        unreviewable_content:
            "Часть содержимого нельзя показать для проверки. Документ отклонён целиком.",
        external_relationship: "В документе обнаружены внешние связи. Их загрузка запрещена.",
        rtf_opaque_payload:
            "Этот RTF содержит темы оформления или служебные данные Word, которые не поддерживаются. Пожалуйста, сохраните документ в формате DOCX и загрузите его",
        rtf_active_content:
            "RTF содержит поля, объекты, скрытый текст или ревизии. Этот режим их не принимает.",
        rtf_settings_text:
            "В служебной группе RTF обнаружено непроверяемое содержимое. Частичный результат не выдаётся.",
        unsupported_rtf:
            "Этот RTF содержит неподдерживаемые элементы. Пожалуйста, сохраните документ в формате DOCX и загрузите его.",
        conversion_mismatch:
            "После преобразования RTF не совпали текст или структура частей. Частичный результат не выдаётся.",
        conversion_failed: "Не удалось преобразовать RTF. Частичный результат не выдаётся.",
        converter_unavailable: "Изолированный конвертер недоступен. Повторите обработку позже.",
        converter_version: "Версия конвертера не прошла проверку. Требуется настройка сервера.",
        unsupported_workbook:
            "В книге есть неподдерживаемые части. Диаграммы, сводные таблицы, объекты и внешние связи не принимаются.",
        unsupported_formula:
            "В книге есть неподдерживаемая формула. Её сохранность нельзя подтвердить.",
        formula_target: "Замена затрагивает формулу или ячейку, участвующую в расчёте.",
        accepted_value_remains:
            "Проверка обнаружила остаток принятого к маскированию значения. Выгрузка заблокирована.",
        native_timeout: "Обработка превысила лимит времени. Разделите документ на меньшие части.",
        native_memory_limit:
            "Обработка превысила лимит памяти. Разделите документ на меньшие части.",
        native_disk_limit:
            "Обработка превысила лимит временных данных. Разделите документ на меньшие части.",
        native_unavailable: "Изолированный обработчик недоступен. Повторите обработку позже.",
        engine_version: "Движок изменился. Выполните обработку и проверку заново.",
        office_stale: "Версия проверки изменилась. Обновите состояние документа.",
    };
    return (
        (code && Object.hasOwn(messages, code) && messages[code]) ||
        "Документ не обработан. Безопасный результат не сформирован. Повторите обработку или обратитесь к администратору."
    );
}
export async function officeRequest<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`/api/office/${path}`, { ...init, cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.detail ?? "Не удалось выполнить обработку Office.");
    return payload as T;
}
export const jsonRequest = (value: unknown, method = "POST"): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
});
export async function downloadOffice(path: string, filename: string) {
    const response = await fetch(`/api/office/${path}`, { cache: "no-store" });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.detail ?? "Файл недоступен.");
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
