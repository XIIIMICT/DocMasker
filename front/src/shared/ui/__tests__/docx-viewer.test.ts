import { describe, expect, it, mock } from "bun:test";

import {
    applyReviewHighlights,
    highlightTexts,
    scrollToReviewTarget,
} from "@/shared/ui/docx-viewer";

function host(html: string): HTMLElement {
    const root = document.createElement("div");
    root.innerHTML = html;
    highlightTexts(root, ["[PERSON_1]", "[ORGANIZATION_1]"]);
    return root;
}

describe("highlightTexts", () => {
    it("wraps a marker exactly once", () => {
        const root = host("<span>Привет, [PERSON_1]!</span>");
        const marks = root.querySelectorAll("mark.docx-marker");
        expect(marks).toHaveLength(1);
        expect(marks[0]?.textContent).toBe("[PERSON_1]");
        expect(root.textContent).toBe("Привет, [PERSON_1]!");
    });

    it("wraps two markers on one line without duplicating", () => {
        const root = host("Меня зовут [PERSON_1], я в [ORGANIZATION_1]");
        const marks = [...root.querySelectorAll("mark.docx-marker")].map((m) => m.textContent);
        expect(marks).toEqual(["[PERSON_1]", "[ORGANIZATION_1]"]);
        expect(root.textContent).toBe("Меня зовут [PERSON_1], я в [ORGANIZATION_1]");
    });

    it("leaves text without markers untouched", () => {
        const root = host("Просто текст");
        expect(root.querySelectorAll("mark")).toHaveLength(0);
        expect(root.textContent).toBe("Просто текст");
    });

    it("handles a marker split across sibling elements", () => {
        // docx-preview may spread a run over several nodes; a marker that lands
        // whole in one node is still wrapped once.
        const root = host("<span>[PERSON_1]</span><span>, привет</span>");
        const marks = root.querySelectorAll("mark.docx-marker");
        expect(marks).toHaveLength(1);
        expect(marks[0]?.textContent).toBe("[PERSON_1]");
    });

    it("re-applying highlights never nests marks (fast highlight changes)", () => {
        const root = document.createElement("div");
        root.innerHTML = "<span>[PERSON_1] и [ORGANIZATION_1]</span>";
        highlightTexts(root, ["[PERSON_1]"]);
        highlightTexts(root, ["[PERSON_1]", "[ORGANIZATION_1]"]);
        highlightTexts(root, ["[ORGANIZATION_1]"]);
        const marks = root.querySelectorAll("mark.docx-marker");
        expect(marks).toHaveLength(1);
        expect(marks[0]?.textContent).toBe("[ORGANIZATION_1]");
        expect(root.querySelectorAll("mark mark")).toHaveLength(0);
        expect(root.textContent).toBe("[PERSON_1] и [ORGANIZATION_1]");
    });
});

describe("applyReviewHighlights", () => {
    it("maps an exact paragraph and range across rendered runs", () => {
        const root = document.createElement("div");
        root.innerHTML = "<p><span>Иван </span><strong>Петров</strong> подписал.</p>";
        applyReviewHighlights(root, [
            {
                id: "candidate-1",
                part: "word/document.xml",
                paragraphIndex: 0,
                containerText: "Иван Петров подписал.",
                start: 0,
                end: 11,
                decision: "pending",
                selected: true,
            },
        ]);
        const marker = root.querySelector<HTMLElement>("mark.docx-review-marker");
        expect(marker?.textContent).toBe("Иван Петров");
        expect(marker?.dataset.docxReviewId).toBe("candidate-1");
        expect(root.textContent).toBe("Иван Петров подписал.");
    });

    it("centers the selected proposal inside the DOCX scroll surface", () => {
        const surface = document.createElement("div");
        surface.className = "docx-viewer__surface";
        surface.innerHTML = "<p>Иван Петров подписал.</p>";
        document.body.append(surface);
        surface.scrollTop = 40;
        Object.defineProperty(surface, "clientHeight", { configurable: true, value: 200 });
        surface.getBoundingClientRect = () =>
            ({ top: 100, bottom: 300, height: 200, left: 0, right: 300, width: 300 }) as DOMRect;
        const scrollTo = mock((options?: ScrollToOptions | number, _y?: number) => {
            surface.dataset.scrollTop =
                typeof options === "number" ? String(options) : String(options?.top);
            surface.dataset.scrollBehavior =
                typeof options === "number" ? "auto" : String(options?.behavior);
        });
        surface.scrollTo = scrollTo;
        const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
        HTMLElement.prototype.getBoundingClientRect = function () {
            if (this.matches("mark.docx-review-marker")) {
                return {
                    top: 250,
                    bottom: 270,
                    height: 20,
                    left: 0,
                    right: 100,
                    width: 100,
                } as DOMRect;
            }
            return originalGetBoundingClientRect.call(this);
        };
        const paragraph = surface.querySelector("p")!;
        paragraph.getBoundingClientRect = () =>
            ({ top: 250, bottom: 270, height: 20, left: 0, right: 300, width: 300 }) as DOMRect;

        try {
            applyReviewHighlights(surface, [
                {
                    id: "candidate-1",
                    part: "word/document.xml",
                    paragraphIndex: 0,
                    containerText: "Иван Петров подписал.",
                    start: 0,
                    end: 11,
                    decision: "accepted",
                    selected: true,
                },
            ]);
            expect(scrollTo).toHaveBeenCalledWith({ top: 100, behavior: "smooth" });
            expect(surface.dataset.scrollBehavior).toBe("smooth");
        } finally {
            HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
            surface.remove();
        }
    });

    it("keeps body paragraph indexes separate from headers and footers", () => {
        const root = document.createElement("div");
        root.innerHTML =
            "<section><header><p>Тестовый реестр</p></header><article><p>Цена 1 250 руб.</p></article><footer><p>Страница 1</p></footer></section>";
        applyReviewHighlights(root, [
            {
                id: "body-price",
                part: "word/document.xml",
                paragraphIndex: 0,
                containerText: "Цена 1 250 руб.",
                start: 5,
                end: 10,
                text: "1 250",
                decision: "pending",
                selected: true,
            },
        ]);
        expect(root.querySelector("article mark")?.textContent).toBe("1 250");
        expect(root.querySelectorAll("header mark, footer mark")).toHaveLength(0);
    });

    it("selects the second identical body paragraph across pages with repeated headers", () => {
        const root = document.createElement("div");
        root.innerHTML =
            "<section><header><p>Цена 1 250 руб.</p></header><article><p>Цена 1 250 руб.</p></article></section><section><header><p>Цена 1 250 руб.</p></header><article><p>Цена 1 250 руб.</p></article></section>";
        applyReviewHighlights(root, [
            {
                id: "second-price",
                part: "word/document.xml",
                paragraphIndex: 1,
                containerText: "Цена 1 250 руб.",
                start: 5,
                end: 10,
                text: "1 250",
                decision: "pending",
                selected: true,
            },
        ]);
        expect(root.querySelectorAll("article")[0]?.querySelector("mark")).toBeNull();
        expect(root.querySelectorAll("article")[1]?.querySelector("mark")?.textContent).toBe(
            "1 250",
        );
        expect(root.querySelectorAll("header mark")).toHaveLength(0);
    });

    it("does not guess when rendered paragraph text does not match the source", () => {
        const root = document.createElement("div");
        root.innerHTML = "<p>Иван Петров подписал изменённую версию.</p>";
        expect(() =>
            applyReviewHighlights(root, [
                {
                    id: "candidate-1",
                    part: "word/document.xml",
                    paragraphIndex: 4,
                    containerText: "Иван Петров подписал.",
                    start: 0,
                    end: 11,
                    decision: "pending",
                    selected: true,
                },
            ]),
        ).toThrow("Не удалось точно сопоставить");
        expect(root.querySelectorAll("mark.docx-review-marker")).toHaveLength(0);
    });
});

describe("scrollToReviewTarget", () => {
    it("uses the stable paragraph position when masked text differs from the source", () => {
        const surface = document.createElement("div");
        surface.className = "docx-viewer__surface";
        surface.innerHTML = "<p>First paragraph</p><p>[PERSON_1] signed.</p>";
        surface.scrollTop = 20;
        Object.defineProperty(surface, "clientHeight", { configurable: true, value: 200 });
        surface.getBoundingClientRect = () =>
            ({ top: 100, bottom: 300, height: 200, left: 0, right: 300, width: 300 }) as DOMRect;
        const scrollTo = mock((options?: ScrollToOptions | number) => {
            surface.dataset.scrollTop =
                typeof options === "number" ? String(options) : String(options?.top);
            surface.dataset.scrollBehavior =
                typeof options === "number" ? "auto" : String(options?.behavior);
        });
        surface.scrollTo = scrollTo;
        const paragraphs = surface.querySelectorAll("p");
        paragraphs[1]!.getBoundingClientRect = () =>
            ({ top: 300, bottom: 320, height: 20, left: 0, right: 300, width: 300 }) as DOMRect;

        scrollToReviewTarget(surface, {
            part: "word/document.xml",
            paragraphIndex: 1,
            containerText: "Контракт Иван Петров подписал.",
            start: 9,
            end: 20,
        });

        expect(scrollTo).toHaveBeenCalledWith({ top: 130, behavior: "smooth" });
        expect(surface.dataset.scrollBehavior).toBe("smooth");
    });
});
