import type { XlsxViewer } from "@silurus/ooxml/xlsx";

import type { XlsxProposal } from "./xlsx-review-data";

/** Paint exact viewport cell bounds without changing or reloading the workbook. */
export function paintXlsxReviewHighlights(
    viewer: XlsxViewer,
    layer: HTMLDivElement,
    byCell: Map<string, XlsxProposal[]>,
    selectedId: string | null,
) {
    const canvas = viewer.canvasElement;
    const host = layer.parentElement;
    if (!host) return;
    const canvasRect = canvas.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    Object.assign(layer.style, {
        left: `${canvasRect.left - hostRect.left}px`,
        top: `${canvasRect.top - hostRect.top}px`,
        width: `${canvasRect.width}px`,
        height: `${canvasRect.height}px`,
    });
    const sheet = viewer.sheetNames[viewer.sheetIndex];
    const fragment = document.createDocumentFragment();
    for (const items of byCell.values()) {
        const first = items[0];
        if (first?.sheet !== sheet) continue;
        const rect = viewer.getCellViewportRect(first.cell);
        if (
            !rect ||
            rect.width <= 0 ||
            rect.height <= 0 ||
            rect.x >= canvasRect.width ||
            rect.y >= canvasRect.height ||
            rect.x + rect.width <= 0 ||
            rect.y + rect.height <= 0
        )
            continue;
        const active = items.some((item) => item.id === selectedId);
        const dictionaryMatch = items.some((item) => item.dictionary_match);
        const decision = items.some((item) => item.decision === "pending")
            ? "pending"
            : items.some((item) => item.decision === "accepted")
              ? "accepted"
              : "rejected";
        const color = active
            ? "accent"
            : decision === "accepted"
              ? "success"
              : decision === "pending"
                ? "warning"
                : "muted";
        const mark = document.createElement("div");
        mark.dataset.reviewCell = first.cell;
        mark.dataset.reviewDecision = decision;
        mark.dataset.reviewActive = String(active);
        mark.dataset.reviewDictionary = String(dictionaryMatch);
        Object.assign(mark.style, {
            position: "absolute",
            boxSizing: "border-box",
            left: `${rect.x}px`,
            top: `${rect.y}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
            border: `${active ? 2 : 1}px ${dictionaryMatch ? "dashed" : "solid"} var(--${color})`,
        });
        fragment.append(mark);
    }
    layer.replaceChildren(fragment);
}
