"use client";

import { renderAsync } from "docx-preview";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { ReviewTextSelection } from "@/shared/api/docx-review";
import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";

export interface DocxReviewHighlight {
    id: string;
    part: string;
    paragraphIndex: number | null;
    containerText: string;
    start: number;
    end: number;
    decision: "pending" | "accepted" | "rejected";
    selected: boolean;
    dictionaryMatch?: boolean;
}

export type DocxReviewNavigationTarget = Pick<
    DocxReviewHighlight,
    "part" | "paragraphIndex" | "containerText" | "start" | "end"
>;

/**
 * Renders a .docx Blob into a scrollable pane via the `docx-preview` library.
 * The container is a live document surface: the user can scroll through the
 * rendered pages in the same place a TextArea would occupy.
 *
 * `surfaceRef` lets a parent observe the scrollable element (e.g. to keep two
 * previews in sync); when omitted, the viewer uses its own internal ref.
 *
 * `highlight` is **preview-only**: every occurrence of a listed substring in
 * the rendered text is wrapped in a `<mark>`. The downloaded document is never
 * altered — this just tints the on-screen result. Pass the mask placeholders
 * for a masked preview, or the restored values for a demasked one.
 */
export function DocxViewer({
    blob,
    surfaceRef: externalRef,
    highlight = [],
    highlightPlaceholders = false,
    activeHighlight = null,
    reviewHighlights = [],
    navigationTarget = null,
    onReviewSelect,
    onManualSelection,
}: {
    blob: Blob;
    surfaceRef?: RefObject<HTMLDivElement | null>;
    highlight?: string[];
    /** Also highlights generated `[LABEL_N]` tokens found directly in the rendered DOCX. */
    highlightPlaceholders?: boolean;
    activeHighlight?: string | null;
    reviewHighlights?: DocxReviewHighlight[];
    navigationTarget?: DocxReviewNavigationTarget | null;
    onReviewSelect?: (id: string) => void;
    onManualSelection?: (selection: ReviewTextSelection) => void;
}) {
    const internalRef = useRef<HTMLDivElement>(null);
    const surfaceRef = externalRef ?? internalRef;
    const [localError, setLocalError] = useState<string | null>(null);
    // Latest highlight list, read by the render pass without re-triggering it.
    const highlightRef = useRef(highlight);
    highlightRef.current = highlight;
    const highlightPlaceholdersRef = useRef(highlightPlaceholders);
    highlightPlaceholdersRef.current = highlightPlaceholders;
    const activeHighlightRef = useRef(activeHighlight);
    activeHighlightRef.current = activeHighlight;
    const reviewHighlightsRef = useRef(reviewHighlights);
    reviewHighlightsRef.current = reviewHighlights;
    const navigationTargetRef = useRef(navigationTarget);
    navigationTargetRef.current = navigationTarget;
    // Whether a document has finished rendering (so highlights can be applied).
    const renderedRef = useRef(false);
    // Generation guard: renderAsync() is async and can resolve after the Blob
    // changed or the component unmounted. Each render/cleanup bumps the
    // generation; a stale render must not write its DOM or apply highlights.
    const generationRef = useRef(0);
    const lastAppliedRef = useRef(0);

    // Render once per document, then apply the current highlight. A change to
    // the highlight list alone re-applies it without re-parsing the document.
    const render = useCallback(async () => {
        const container = surfaceRef.current;
        if (!container) return;
        const generation = ++generationRef.current;
        container.innerHTML = "";
        setLocalError(null);
        renderedRef.current = false;
        try {
            await renderAsync(blob, container);
            // Ignore a stale render: a newer Blob was selected, or cleanup ran.
            if (generation !== generationRef.current) return;
            renderedRef.current = true;
            lastAppliedRef.current = generation;
            if (highlightRef.current.length > 0 || highlightPlaceholdersRef.current) {
                highlightTexts(
                    container,
                    highlightRef.current,
                    activeHighlightRef.current,
                    highlightPlaceholdersRef.current,
                );
            }
            applyReviewHighlights(container, reviewHighlightsRef.current);
            if (activeHighlightRef.current) {
                scrollToMarker(container, "mark.docx-marker.is-selected");
            } else if (navigationTargetRef.current) {
                scrollToReviewTarget(container, navigationTargetRef.current);
            }
        } catch {
            if (generation !== generationRef.current) return;
            setLocalError("Не удалось отобразить предпросмотр документа.");
        }
    }, [blob, surfaceRef]);

    useEffect(() => {
        void render();
        return () => {
            // Invalidate any in-flight renderAsync() before clearing the DOM.
            generationRef.current += 1;
            renderedRef.current = false;
            if (surfaceRef.current) {
                surfaceRef.current.innerHTML = "";
            }
        };
    }, [render, surfaceRef]);

    // Re-apply highlights when the list changes, but only once a render exists
    // and only for the generation currently on screen.
    useLayoutEffect(() => {
        const container = surfaceRef.current;
        if (!container || !renderedRef.current) return;
        if (lastAppliedRef.current !== generationRef.current) return;
        highlightTexts(container, highlight, activeHighlight, highlightPlaceholders);
        applyReviewHighlights(container, reviewHighlights);
        if (activeHighlight) {
            scrollToMarker(container, "mark.docx-marker.is-selected");
        } else if (navigationTarget) scrollToReviewTarget(container, navigationTarget);
    }, [
        activeHighlight,
        highlight,
        highlightPlaceholders,
        navigationTarget,
        reviewHighlights,
        surfaceRef,
    ]);

    /** Resolve a single-paragraph text selection into an exact review locator. */
    const resolveManualSelection = useCallback(
        (x: number, y: number): ReviewTextSelection | null => {
            const surface = surfaceRef.current;
            if (!surface) return null;
            const selection = window.getSelection();
            if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
            const range = selection.getRangeAt(0);
            const closestParagraph = (node: Node) => {
                const element =
                    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
                return element?.closest("p") ?? null;
            };
            const startParagraph = closestParagraph(range.startContainer);
            const endParagraph = closestParagraph(range.endContainer);
            if (
                !startParagraph ||
                startParagraph !== endParagraph ||
                !surface.contains(startParagraph)
            )
                return null;
            const text = range.toString();
            const containerText = startParagraph.textContent ?? "";
            const offsetAt = (node: Node, offset: number) => {
                const before = document.createRange();
                before.selectNodeContents(startParagraph);
                before.setEnd(node, offset);
                return before.toString().length;
            };
            const start = offsetAt(range.startContainer, range.startOffset);
            const end = offsetAt(range.endContainer, range.endOffset);
            if (!text.trim() || containerText.slice(start, end) !== text) return null;
            return { text, containerText, start, end, x, y };
        },
        [surfaceRef],
    );

    return (
        <div className="docx-viewer">
            {localError ? <div className="docx-viewer__error">{localError}</div> : null}
            <div
                ref={surfaceRef}
                className="docx-viewer__surface"
                onMouseUp={(event) => {
                    if (!onManualSelection || event.button !== 0) return;
                    const selection = resolveManualSelection(event.clientX, event.clientY);
                    if (selection) onManualSelection(selection);
                }}
                onClick={(event) => {
                    const target = event.target;
                    if (!(target instanceof Element)) return;
                    const id =
                        target.closest<HTMLElement>("[data-docx-review-id]")?.dataset.docxReviewId;
                    if (id) onReviewSelect?.(id);
                }}
                onContextMenu={(event) => {
                    if (!onManualSelection) return;
                    const selection = resolveManualSelection(event.clientX, event.clientY);
                    if (!selection) return;
                    event.preventDefault();
                    onManualSelection(selection);
                }}
            />
        </div>
    );
}

/** Scroll to an exact structural or text-context match without painting the result. */
export function scrollToReviewTarget(root: HTMLElement, target: DocxReviewNavigationTarget): void {
    const paragraphs = Array.from(root.querySelectorAll<HTMLParagraphElement>("p"));
    let paragraph: HTMLParagraphElement | undefined;
    if (
        target.part === "word/document.xml" &&
        target.paragraphIndex !== null &&
        paragraphs[target.paragraphIndex]
    ) {
        paragraph = paragraphs[target.paragraphIndex];
    } else {
        const prefix = target.containerText.slice(0, target.start);
        const suffix = target.containerText.slice(target.end);
        const matches = paragraphs.filter((candidate) => {
            const text = candidate.textContent ?? "";
            if (text === target.containerText) return true;
            return Boolean((prefix || suffix) && text.startsWith(prefix) && text.endsWith(suffix));
        });
        if (matches.length === 1) paragraph = matches[0];
    }
    if (!paragraph) return;
    const surface = root.closest<HTMLElement>(".docx-viewer__surface") ?? root;
    const surfaceRect = surface.getBoundingClientRect();
    const paragraphRect = paragraph.getBoundingClientRect();
    const visibleCenter = surfaceRect.top + surface.clientTop + surface.clientHeight / 2;
    const paragraphCenter = paragraphRect.top + paragraphRect.height / 2;
    surface.scrollTo({
        top: surface.scrollTop + paragraphCenter - visibleCenter,
        behavior: "smooth",
    });
}

function scrollToMarker(root: HTMLElement, selector: string): void {
    const marker = root.querySelector<HTMLElement>(selector);
    if (!marker) return;
    const surface = root.closest<HTMLElement>(".docx-viewer__surface") ?? root;
    const surfaceRect = surface.getBoundingClientRect();
    const markerRect = marker.getBoundingClientRect();
    surface.scrollTo({
        top:
            surface.scrollTop +
            markerRect.top +
            markerRect.height / 2 -
            (surfaceRect.top + surface.clientTop + surface.clientHeight / 2),
        behavior: "smooth",
    });
}

/** Apply review markers only when the rendered paragraph matches source text exactly. */
export function applyReviewHighlights(root: HTMLElement, items: DocxReviewHighlight[]): void {
    for (const mark of Array.from(root.querySelectorAll("mark.docx-review-marker"))) {
        const parent = mark.parentNode;
        if (!parent) continue;
        while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
        parent.removeChild(mark);
    }
    const paragraphs = Array.from(root.querySelectorAll("p"));
    const byParagraph = new Map<HTMLParagraphElement, DocxReviewHighlight[]>();
    for (const item of items) {
        const matches = paragraphs.filter(
            (paragraph) => paragraph.textContent === item.containerText,
        );
        let paragraph: HTMLParagraphElement | undefined;
        if (
            item.part === "word/document.xml" &&
            item.paragraphIndex !== null &&
            paragraphs[item.paragraphIndex]?.textContent === item.containerText
        ) {
            paragraph = paragraphs[item.paragraphIndex];
        } else if (matches.length === 1) {
            paragraph = matches[0];
        }
        if (
            !paragraph ||
            item.start < 0 ||
            item.end <= item.start ||
            item.end > item.containerText.length
        ) {
            continue;
        }
        const list = byParagraph.get(paragraph) ?? [];
        list.push(item);
        byParagraph.set(paragraph, list);
    }
    for (const [paragraph, spans] of byParagraph) {
        for (const item of spans.sort((a, b) => b.start - a.start)) {
            const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
            let cursor = 0;
            let startNode: Text | null = null;
            let endNode: Text | null = null;
            let startOffset = 0;
            let endOffset = 0;
            let current = walker.nextNode() as Text | null;
            while (current) {
                const text = current.textContent ?? "";
                if (
                    startNode === null &&
                    item.start >= cursor &&
                    item.start <= cursor + text.length
                ) {
                    startNode = current;
                    startOffset = item.start - cursor;
                }
                if (item.end >= cursor && item.end <= cursor + text.length) {
                    endNode = current;
                    endOffset = item.end - cursor;
                    break;
                }
                cursor += text.length;
                current = walker.nextNode() as Text | null;
            }
            if (!startNode || !endNode) continue;
            const range = document.createRange();
            range.setStart(startNode, startOffset);
            range.setEnd(endNode, endOffset);
            const mark = document.createElement("mark");
            mark.className = `docx-review-marker docx-review-marker--${item.decision}${item.selected ? " is-selected" : ""}${item.dictionaryMatch ? " is-dictionary" : ""}`;
            mark.dataset.docxReviewId = item.id;
            mark.append(range.extractContents());
            range.insertNode(mark);
        }
    }
    const selected = root.querySelector<HTMLElement>("mark.docx-review-marker.is-selected");
    if (selected) {
        const surface = root.closest<HTMLElement>(".docx-viewer__surface") ?? root;
        const centerSelected = () => {
            if (!selected.isConnected) return;
            const surfaceRect = surface.getBoundingClientRect();
            const selectedRect = selected.getBoundingClientRect();
            const visibleCenter = surfaceRect.top + surface.clientTop + surface.clientHeight / 2;
            const selectedCenter = selectedRect.top + selectedRect.height / 2;
            surface.scrollTo({
                top: surface.scrollTop + selectedCenter - visibleCenter,
                behavior: "smooth",
            });
        };
        centerSelected();
    }
}

/** Wrap every occurrence of any `needles` across runs in each rendered paragraph. */
export function highlightTexts(
    root: HTMLElement,
    needles: string[],
    activeNeedle: string | null = null,
    includeGeneratedPlaceholders = false,
): void {
    // Undo any previous pass first, so re-applying never nests marks.
    for (const mark of Array.from(root.querySelectorAll("mark.docx-marker"))) {
        mark.replaceWith(document.createTextNode(mark.textContent ?? ""));
    }

    const escaped = needles
        .filter((needle) => needle.length > 0)
        .map((needle) => needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const generatedLabels = LABEL_CATALOGUE.map((entry) => entry.id.toUpperCase());
    const generatedPattern = includeGeneratedPlaceholders
        ? `\\[(?:${generatedLabels.join("|")})_\\d+\\]`
        : "";
    const alternatives = [...escaped, ...(generatedPattern ? [generatedPattern] : [])];
    if (alternatives.length === 0) return;
    const pattern = new RegExp(alternatives.join("|"), "g");

    const paragraphs = Array.from(root.querySelectorAll("p"));
    const containers: HTMLElement[] = paragraphs.length ? paragraphs : [root];
    for (const paragraph of containers) {
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        const nodes: Array<{ node: Text; start: number; end: number }> = [];
        let content = "";
        let current = walker.nextNode() as Text | null;
        while (current) {
            const start = content.length;
            content += current.textContent ?? "";
            nodes.push({ node: current, start, end: content.length });
            current = walker.nextNode() as Text | null;
        }

        const matches = Array.from(content.matchAll(pattern));
        for (const match of matches.reverse()) {
            const start = match.index ?? 0;
            const end = start + match[0].length;
            const startEntry = nodes.find((entry) => start >= entry.start && start < entry.end);
            const endEntry = nodes.find((entry) => end > entry.start && end <= entry.end);
            if (!startEntry || !endEntry) continue;

            const range = document.createRange();
            range.setStart(startEntry.node, start - startEntry.start);
            range.setEnd(endEntry.node, end - endEntry.start);
            const mark = document.createElement("mark");
            mark.className = `docx-marker${match[0] === activeNeedle ? " is-selected" : ""}`;
            mark.append(range.extractContents());
            range.insertNode(mark);
        }
    }
}
