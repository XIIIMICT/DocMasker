import { renderAsync } from "docx-preview";

import { printXlsx } from "@/features/masking/xlsx-print";
import { renderDocxElement } from "@/shared/ui/docx-preview-layout";
import { sanitizeDocxPreview } from "@/shared/ui/docx-safety";

/** Print only a freshly authorized confirmed artifact, never the source review DOM. */
export async function printOfficeResult(
    id: string,
    spreadsheet: boolean,
    host: HTMLElement,
    signal: AbortSignal,
) {
    const response = await fetch(`/api/office/documents/${id}/result`, {
        cache: "no-store",
        signal,
    });
    if (!response.ok) throw new Error("Подтверждённый файл недоступен для печати.");
    const blob = await response.blob();
    signal.throwIfAborted();
    if (spreadsheet) return printXlsx(blob, host, signal);

    const staged = document.createElement("div");
    await renderAsync(blob, staged, undefined, {
        renderAltChunks: false,
        h: renderDocxElement,
    });
    signal.throwIfAborted();
    sanitizeDocxPreview(staged);
    const frame = document.createElement("iframe");
    frame.title = "Печать подтверждённого документа";
    frame.tabIndex = -1;
    frame.setAttribute("sandbox", "allow-same-origin allow-modals");
    await new Promise<void>((resolve, reject) => {
        let timeout: ReturnType<typeof setTimeout>;
        function cleanup() {
            clearTimeout(timeout);
            signal.removeEventListener("abort", cancel);
            frame.remove();
        }
        function cancel() {
            cleanup();
            reject(signal.reason);
        }
        frame.addEventListener(
            "load",
            async () => {
                try {
                    const target = frame.contentWindow;
                    if (!target) throw new Error("Не удалось подготовить печать документа.");
                    await target.document.fonts.ready;
                    signal.throwIfAborted();
                    target.addEventListener("afterprint", cleanup, { once: true });
                    target.print();
                    resolve();
                } catch (reason) {
                    cleanup();
                    reject(reason);
                }
            },
            { once: true },
        );
        signal.addEventListener("abort", cancel, { once: true });
        timeout = setTimeout(() => {
            cleanup();
            reject(new Error("Подготовка печати не завершена. Скачайте документ."));
        }, 120000);
        frame.srcdoc = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Подтверждённый документ</title><style>body{margin:0;background:white;color:black}.docx-wrapper{padding:0!important;background:white!important}.docx-wrapper>section.docx{box-shadow:none!important;margin:0!important}@page{margin:0}</style></head><body>${staged.innerHTML}</body></html>`;
        host.replaceChildren(frame);
    });
}
