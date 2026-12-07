import { describe, expect, it } from "bun:test";

import {
    codePointToUtf16,
    utf16ToCodePoint,
    exactCodePointRange,
} from "@/shared/ui/docx-coordinates";
import { applyReviewHighlights } from "@/shared/ui/docx-viewer";

describe("DOCX source coordinates", () => {
    it("converts both ways without normalizing emoji or combining sequences", () => {
        const text = "📎🐕 е\u0308 1 250 руб.";
        expect(codePointToUtf16(text, 7)).toBe(9);
        expect(utf16ToCodePoint(text, 9)).toBe(7);
        expect(exactCodePointRange(text, 3, 4, "е")).toBeNull();
        expect(exactCodePointRange(text, 3, 5, "е\u0308")).toEqual({ start: 5, end: 7 });
        expect(utf16ToCodePoint(text, 1)).toBeNull();
    });
    it("highlights the second identical occurrence after multiple emoji and split runs", () => {
        const text = "📎🐕 Цена 1 250 руб.; акция 1 250 руб.";
        const prefix = "📎🐕 Цена 1 250 руб.; акция ";
        const root = document.createElement("div");
        root.innerHTML = "<p>📎🐕 Цена 1 250 руб.; акция <b>1 </b><i>250 руб.</i></p>";
        applyReviewHighlights(root, [
            {
                id: "second",
                part: "word/document.xml",
                paragraphIndex: 0,
                containerText: text,
                start: [...prefix].length,
                end: [...text].length,
                text: "1 250 руб.",
                decision: "pending",
                selected: false,
            },
        ]);
        expect(root.querySelector("mark")?.textContent).toBe("1 250 руб.");
        expect(root.querySelector("p")?.firstChild?.textContent).toBe(prefix);
    });
});

import { resolveDocxSelection } from "@/shared/ui/docx-coordinates";

it("rejects selections across paragraphs and cells instead of trimming them", () => {
    for (const html of [
        "<p>первый</p><p>второй</p>",
        "<table><tr><td><p>первый</p></td><td><p>второй</p></td></tr></table>",
    ]) {
        const root = document.createElement("div");
        root.innerHTML = html;
        document.body.append(root);
        const paragraphs = root.querySelectorAll("p");
        const range = document.createRange();
        range.setStart(paragraphs[0]!.firstChild!, 0);
        range.setEnd(paragraphs[1]!.firstChild!, 3);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        expect(() => resolveDocxSelection(root, selection)).toThrow(
            "Выделите фрагмент внутри одного абзаца",
        );
        root.remove();
    }
});

it("rejects a partial combining grapheme in manual selection", () => {
    const root = document.createElement("div");
    root.innerHTML = "<p>е\u0308 сумма</p>";
    document.body.append(root);
    const range = document.createRange();
    range.setStart(root.querySelector("p")!.firstChild!, 0);
    range.setEnd(root.querySelector("p")!.firstChild!, 1);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(() => resolveDocxSelection(root, selection)).toThrow("целый символ");
    root.remove();
});
