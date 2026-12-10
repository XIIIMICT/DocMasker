import { defaultOptions, type HElement } from "docx-preview";

/** Tag layout text at the renderer boundary, never by guessing from visible whitespace. */
export function renderDocxElement(value: HElement | Node | string): Node {
    const node = defaultOptions.h(value);
    // docx-preview 0.4.1 renders w:tab with a literal string child. A w:t
    // containing that same character reaches the span factory as a Text node.
    if (
        typeof value === "object" &&
        !(value instanceof Node) &&
        value.tagName === "span" &&
        Array.isArray(value.children) &&
        value.children.length === 1 &&
        value.children[0] === "\u2003" &&
        node instanceof HTMLElement
    )
        node.dataset.docxLayout = "tab";
    return node;
}
