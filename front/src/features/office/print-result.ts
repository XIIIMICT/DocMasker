import { sanitizeDocxPreview } from "@/shared/ui/docx-safety";

const PRINT_DOCUMENT = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src blob: data:; font-src blob: data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"><style>body{margin:0;background:white;color:black}.docx-wrapper{padding:0!important;background:white!important}.docx-wrapper>section.docx{box-shadow:none!important;margin:0!important}</style></head><body></body></html>`;

/** Print a freshly authorized confirmed artifact inside a script-free frame. */
export async function printOfficeResult(
    id: string,
    spreadsheet: boolean,
    host: HTMLElement,
    signal: AbortSignal,
) {
    const response = await fetch(`/api/office/documents/${id}/artifacts/result`, {
        cache: "no-store",
        signal,
    });
    if (!response.ok) throw new Error("Подтверждённый файл недоступен для печати.");
    const blob = await response.blob();
    signal.throwIfAborted();

    const staged = document.createElement("div");
    let styles: HTMLElement[] = [];
    if (spreadsheet) {
        const { buildXlsxPrintDocument } = await import("./print-xlsx");
        const book = await buildXlsxPrintDocument(blob, signal);
        styles = Array.from(book.head.querySelectorAll("style"));
        staged.append(...Array.from(book.body.childNodes));
    } else {
        const { renderAsync } = await import("docx-preview");
        await renderAsync(blob, staged, undefined, { renderAltChunks: false });
        sanitizeDocxPreview(staged);
    }
    signal.throwIfAborted();

    const frame = document.createElement("iframe");
    frame.title = "Печать подтверждённого документа";
    frame.tabIndex = -1;
    frame.setAttribute("sandbox", "allow-same-origin allow-modals");
    await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout>;
        let finished = false;
        function cleanup() {
            clearTimeout(timer);
            signal.removeEventListener("abort", cancel);
            frame.remove();
        }
        function cancel() {
            cleanup();
            if (!finished) reject(signal.reason);
        }
        frame.addEventListener(
            "load",
            () => {
                void (async () => {
                    try {
                        const target = frame.contentWindow;
                        if (!target) throw new Error("Не удалось подготовить печать документа.");
                        target.document.head.append(...styles);
                        target.document.body.append(...Array.from(staged.childNodes));
                        await target.document.fonts.ready;
                        signal.throwIfAborted();
                        target.addEventListener("afterprint", cleanup, { once: true });
                        target.print();
                        finished = true;
                        clearTimeout(timer);
                        timer = setTimeout(cleanup, 120000);
                        resolve();
                    } catch (reason) {
                        cleanup();
                        reject(reason);
                    }
                })();
            },
            { once: true },
        );
        signal.addEventListener("abort", cancel, { once: true });
        timer = setTimeout(() => {
            cleanup();
            reject(new Error("Подготовка печати не завершена. Скачайте документ."));
        }, 120000);
        frame.srcdoc = PRINT_DOCUMENT;
        host.replaceChildren(frame);
    });
}
