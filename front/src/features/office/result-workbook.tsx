"use client";

import type { XlsxViewer } from "@silurus/ooxml/xlsx";
import { useEffect, useRef, useState } from "react";

export function ResultWorkbook({
    blob,
    label = "Замаскированная книга Excel",
}: {
    blob: Blob;
    label?: string;
}) {
    const host = useRef<HTMLDivElement>(null);
    const [failedBlob, setFailedBlob] = useState<Blob | null>(null);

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
                        if (live) setFailedBlob(blob);
                    },
                });
                await viewer.load(bytes);
            })
            .catch(() => {
                if (live) setFailedBlob(blob);
            });
        return () => {
            live = false;
            viewer?.destroy();
        };
    }, [blob]);

    return (
        <>
            {failedBlob === blob && <p role="status">Предпросмотр книги недоступен.</p>}
            <div ref={host} className="h-full min-h-64 w-full" aria-label={label} />
        </>
    );
}
