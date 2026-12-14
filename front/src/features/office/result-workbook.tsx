"use client";

import type { XlsxViewer } from "@silurus/ooxml/xlsx";
import { useEffect, useRef, useState } from "react";

export function ResultWorkbook({ blob }: { blob: Blob }) {
    const host = useRef<HTMLDivElement>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        const surface = host.current;
        if (!surface) return;
        let viewer: XlsxViewer | undefined;
        let live = true;
        void Promise.all([import("@silurus/ooxml/xlsx"), blob.arrayBuffer()])
            .then(async ([{ XlsxViewer }, bytes]) => {
                if (!live) return;
                viewer = new XlsxViewer(surface, {
                    showScrollbars: true,
                    showZoomSlider: true,
                    onError: () => {
                        if (live) setFailed(true);
                    },
                });
                await viewer.load(bytes);
            })
            .catch(() => {
                if (live) setFailed(true);
            });
        return () => {
            live = false;
            viewer?.destroy();
        };
    }, [blob]);

    return (
        <>
            {failed && <p role="status">Предпросмотр книги недоступен. Файл можно скачать.</p>}
            <div
                ref={host}
                className="h-full min-h-64 w-full"
                aria-label="Замаскированная книга Excel"
            />
        </>
    );
}
