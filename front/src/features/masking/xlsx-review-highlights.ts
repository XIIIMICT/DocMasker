import type { XlsxViewer } from "@silurus/ooxml/xlsx";

import type { XlsxSearchHit } from "@/shared/api/xlsx-review";

import type { XlsxProposal } from "./xlsx-review-data";

/** Paint exact viewport cell bounds without changing or reloading the workbook. */
export function paintXlsxReviewHighlights(
    viewer: XlsxViewer,
    layer: HTMLDivElement,
    byCell: Map<string, XlsxProposal[]>,
    selectedId: string | null,
    searchHits: XlsxSearchHit[] = [],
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
    const searchCells = new Set<string>();
    for (const hit of searchHits) {
        if (hit.sheet !== sheet || searchCells.has(hit.cell)) continue;
        searchCells.add(hit.cell);
        const rect = viewer.getCellViewportRect(hit.cell);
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
        const mark = document.createElement("div");
        mark.dataset.searchCell = hit.cell;
        Object.assign(mark.style, {
            position: "absolute",
            boxSizing: "border-box",
            left: `${rect.x + 2}px`,
            top: `${rect.y + 2}px`,
            width: `${Math.max(0, rect.width - 4)}px`,
            height: `${Math.max(0, rect.height - 4)}px`,
            background: "color-mix(in srgb, var(--warning) 16%, transparent)",
            outline: "2px dashed var(--warning)",
            outlineOffset: "-2px",
            pointerEvents: "none",
        });
        fragment.append(mark);
    }
    layer.replaceChildren(fragment);
}
