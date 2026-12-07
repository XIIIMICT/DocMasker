/** DOCX API offsets always refer to source Unicode code points, never normalized text. */
export function codePointToUtf16(text: string, offset: number): number | null {
    if (!Number.isInteger(offset) || offset < 0) return null;
    let point = 0;
    let units = 0;
    for (const char of text) {
        if (point === offset) return units;
        point++;
        units += char.length;
    }
    return point === offset ? units : null;
}

export function utf16ToCodePoint(text: string, offset: number): number | null {
    if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return null;
    let units = 0;
    let point = 0;
    for (const char of text) {
        if (units === offset) return point;
        units += char.length;
        point++;
        if (units > offset) return null;
    }
    return units === offset ? point : null;
}

export function exactCodePointRange(text: string, start: number, end: number, expected: string) {
    const left = codePointToUtf16(text, start);
    const right = codePointToUtf16(text, end);
    if (left === null || right === null || end <= start || text.slice(left, right) !== expected)
        return null;
    const boundaries = new Set([0, text.length]);
    for (const segment of new Intl.Segmenter("ru", { granularity: "grapheme" }).segment(text))
        boundaries.add(segment.index);
    return boundaries.has(left) && boundaries.has(right) ? { start: left, end: right } : null;
}

export function codePointSlice(text: string, start: number, end?: number): string {
    return Array.from(text).slice(start, end).join("");
}

export const DOCX_BINDING_ERROR =
    "Не удалось точно сопоставить фрагмент с исходным абзацем DOCX. Выделите его заново.";

export function resolveDocxSelection(surface: HTMLElement, selection: Selection) {
    if (selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    const paragraphOf = (node: Node) =>
        (node instanceof Element ? node : node.parentElement)?.closest("p");
    const paragraph = paragraphOf(range.startContainer);
    if (
        !paragraph ||
        paragraph !== paragraphOf(range.endContainer) ||
        !surface.contains(paragraph)
    ) {
        throw new Error("Выделите фрагмент внутри одного абзаца");
    }
    const text = range.toString();
    const containerText = paragraph.textContent ?? "";
    const position = (node: Node, offset: number) => {
        const prefix = document.createRange();
        prefix.selectNodeContents(paragraph);
        prefix.setEnd(node, offset);
        return utf16ToCodePoint(containerText, prefix.toString().length);
    };
    const start = position(range.startContainer, range.startOffset);
    const end = position(range.endContainer, range.endOffset);
    if (start === null || end === null || !text.trim()) throw new Error(DOCX_BINDING_ERROR);
    if (!exactCodePointRange(containerText, start, end, text)) {
        throw new Error("Выделите целый символ с комбинирующим знаком.");
    }
    return { text, containerText, start, end };
}
