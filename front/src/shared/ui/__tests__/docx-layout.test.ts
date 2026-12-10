import { describe, expect, test } from "bun:test";

import { docxSourceText, resolveDocxSelection } from "../docx-coordinates";
import { renderDocxElement } from "../docx-preview-layout";
import { applyReviewHighlights } from "../docx-viewer";

function paragraph() {
    const p = document.createElement("p");
    p.append("2010–2012", renderDocxElement({ tagName: "span", children: ["\u2003"] }));
    const name = document.createElement("b");
    name.textContent = "ЗАО «Тестовый интегратор»";
    p.append(name, ", Тестоград");
    return p;
}

describe("DOCX renderer layout provenance", () => {
    test("tags generated tabs but preserves literal source em spaces", () => {
        const tab = renderDocxElement({ tagName: "span", children: ["\u2003"] });
        const literal = renderDocxElement({
            tagName: "span",
            children: [document.createTextNode("\u2003")],
        });
        expect(tab.textContent).toBe("\u2003");
        expect(literal.textContent).toBe("\u2003");
        expect(docxSourceText(tab)).toBe("");
        expect(docxSourceText(literal)).toBe("\u2003");
    });

    test("highlights only the second exact paragraph after a generated tab", () => {
        const root = document.createElement("div");
        root.append(paragraph(), paragraph());
        const text = "ЗАО «Тестовый интегратор»";
        const containerText = "2010–2012" + text + ", Тестоград";
        applyReviewHighlights(root, [
            {
                id: "second-organization",
                part: "word/document.xml",
                paragraphIndex: 1,
                containerText,
                start: 9,
                end: 9 + [...text].length,
                text,
                decision: "pending",
                selected: true,
            },
        ]);
        expect(root.querySelectorAll("p")[0]!.querySelector("mark")).toBeNull();
        expect(root.querySelectorAll("p")[1]!.querySelector("mark")?.textContent).toBe(text);
        expect(root.querySelectorAll('[data-docx-layout="tab"]')).toHaveLength(2);
    });

    test("manual selection returns original code points across tabs and split runs", () => {
        const p = paragraph();
        document.body.append(p);
        try {
            const range = document.createRange();
            range.setStart(p.firstChild!, 0);
            range.setEnd(p.querySelector("b")!.firstChild!, 3);
            const selection = window.getSelection()!;
            selection.removeAllRanges();
            selection.addRange(range);
            expect(resolveDocxSelection(p, selection)).toEqual({
                text: "2010–2012ЗАО",
                containerText: "2010–2012ЗАО «Тестовый интегратор», Тестоград",
                start: 0,
                end: 12,
            });
            expect(p.querySelector('[data-docx-layout="tab"]')?.textContent).toBe("\u2003");
        } finally {
            p.remove();
        }
    });

    test("ordinary whitespace differences still fail closed", () => {
        const root = document.createElement("div");
        root.innerHTML = "<p>ЗАО\u2003«Тестовый интегратор»</p>";
        expect(() =>
            applyReviewHighlights(root, [
                {
                    id: "wrong",
                    part: "word/document.xml",
                    paragraphIndex: 0,
                    containerText: "ЗАО «Тестовый интегратор»",
                    start: 0,
                    end: 3,
                    decision: "pending",
                    selected: true,
                },
            ]),
        ).toThrow("Не удалось точно сопоставить");
        expect(root.querySelector("mark")).toBeNull();
    });
});
