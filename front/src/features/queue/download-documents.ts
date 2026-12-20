import { readErrorDetail } from "@/features/masking/mask-requests";

const MAX_FILES = 20;
const MAX_BYTES = 100 * 1024 ** 2;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** Build a documents-only archive; publish nothing if any result is unavailable. */
export async function collectDocuments(
    selected: { id: string; extension: "docx" | "xlsx" }[],
    signal: AbortSignal,
    progress: (completed: number, total: number) => void,
) {
    if (!selected.length || selected.length > MAX_FILES)
        throw new Error("Выберите от 1 до 20 документов.");
    const { default: JSZip } = await import("jszip");
    const archive = new JSZip();
    let totalBytes = 0;
    for (const [index, item] of selected.entries()) {
        signal.throwIfAborted();
        if (!UUID.test(item.id)) throw new Error("Некорректный идентификатор документа.");
        const response = await fetch(`/api/office/documents/${item.id}/artifacts/result`, {
            cache: "no-store",
            signal,
        });
        if (!response.ok) throw new Error(await readErrorDetail(response));
        const sizeHeader = response.headers.get("Content-Length");
        if (sizeHeader && Number(sizeHeader) > MAX_BYTES - totalBytes)
            throw new Error("Общий размер документов превышает 100 МиБ.");
        const content = await response.arrayBuffer();
        signal.throwIfAborted();
        totalBytes += content.byteLength;
        if (totalBytes > MAX_BYTES) throw new Error("Общий размер документов превышает 100 МиБ.");
        archive.file(`document-${String(index + 1).padStart(3, "0")}.${item.extension}`, content);
        progress(index + 1, selected.length);
    }
    const blob = await archive.generateAsync({ type: "blob", compression: "STORE" });
    signal.throwIfAborted();
    return blob;
}
