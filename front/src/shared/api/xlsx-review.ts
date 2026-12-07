export type XlsxSearchHit = {
    sheet: string;
    cell: string;
    row: number;
    column: number;
    value: string;
    start: number;
    end: number;
};

export async function searchXlsxText(
    file: File,
    text: string,
    sessionId: string | null,
    signal?: AbortSignal,
): Promise<XlsxSearchHit[]> {
    const form = new FormData();
    if (sessionId) form.append("session_id", sessionId);
    else form.append("file", file, file.name);
    form.append("text", text);
    const response = await fetch("/api/search-xlsx", { method: "POST", body: form, signal });
    if (!response.ok) {
        if (response.status === 413) {
            throw new Error("Запрос превышает лимит сервера (413). Попробуйте уменьшить книгу.");
        }
        const body = (await response.json().catch(() => null)) as { detail?: string } | null;
        throw new Error(body?.detail ?? `Ошибка сервера (${response.status}).`);
    }
    return (await response.json()) as XlsxSearchHit[];
}
