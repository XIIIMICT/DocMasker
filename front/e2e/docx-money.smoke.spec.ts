import { readFile, writeFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";

async function fixture() {
    const zip = await JSZip.loadAsync(
        await readFile(new URL("./fixtures/sample.docx", import.meta.url)),
    );
    const body = `<w:p><w:r><w:t xml:space="preserve">📎🐕 ё Цена 1 250 руб.; акция </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">1 </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>250 руб.</w:t></w:r></w:p><w:p><w:r><w:t>Следующий абзац</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Первая ячейка</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Вторая ячейка</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
    zip.file(
        "word/document.xml",
        `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    );
    return zip.generateAsync({ type: "nodebuffer" });
}

test.beforeEach(async ({ context, page }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires local test entry");
    const response = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(response.headers().location).not.toContain("error=");
    await page.addLocatorHandler(
        page.getByRole("button", { name: "Закрыть инструкцию" }),
        async () => {
            await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        },
    );
    await page.goto("/");
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "money-synthetic.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: Buffer.from(await fixture()),
    });
});

async function detect(page: Page) {
    await page.getByText("Суммы", { exact: true }).click();
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    await expect(page.locator(".review-card--amount")).toHaveCount(2);
    // Source review does not construct the optional result or YAML in advance.
    await expect(page.getByRole("tab", { name: "Ключи демаскировки", exact: true })).toBeEnabled();
    await page.getByRole("tab", { name: "Оригинал с пометками", exact: true }).click();
    await expect(page.locator(".docx-viewer__surface p")).toHaveCount(4);
}

test("DOCX acceptance waits for preview and the first ready click accepts", async ({ page }) => {
    await page.evaluate(() => {
        const read = Blob.prototype.arrayBuffer;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        (window as typeof window & { releaseMoneyRender: () => void }).releaseMoneyRender = release;
        Blob.prototype.arrayBuffer = async function () {
            if (this.type.includes("wordprocessingml")) await gate;
            return read.call(this);
        };
    });
    const releasePreview = () =>
        page.evaluate(() =>
            (window as typeof window & { releaseMoneyRender: () => void }).releaseMoneyRender(),
        );
    try {
        await page.getByText("Суммы", { exact: true }).click();
        await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
        await expect(page.locator(".review-card--amount")).toHaveCount(2);
        const firstCard = page.locator(".review-card.is-selected");
        const firstNumber = await firstCard.locator(".review-card__number").textContent();
        const accept = firstCard.getByRole("button", { name: "Принять", exact: true });
        await expect(accept).toBeDisabled();
        await expect(
            page.getByRole("button", { name: "Принять оставшиеся предложения" }),
        ).toBeDisabled();
        await expect(
            page.getByRole("status").filter({ hasText: "Готовим предпросмотр…" }),
        ).toBeVisible();
        await expect(page.locator(".review-card--pending")).toHaveCount(2);
        await releasePreview();
        await expect(accept).toBeEnabled();
        await expect(
            page.getByRole("status").filter({ hasText: "Готовим предпросмотр…" }),
        ).toHaveCount(0);
        await accept.click();
        await expect(page.locator(".review-card--pending")).toHaveCount(1);
        await page.getByRole("button", { name: /Принятые предложения/ }).click();
        const accepted = page.locator(".review-card--accepted");
        await expect(accepted).toHaveCount(1);
        await expect(accepted.locator(".review-card__number")).toHaveText(firstNumber!);
        await expect(accepted).toContainText("✓ Принято");
    } finally {
        await releasePreview();
    }
});

test("DOCX: second money occurrence after emoji, manual pending, explicit accept and actual download", async ({
    page,
}, testInfo) => {
    await detect(page);
    const cards = page.locator(".review-card--amount");
    await cards.nth(1).locator(".review-card__select").click();
    await expect(page.locator("mark.docx-review-marker.is-selected")).toHaveText("1 250");
    await expect
        .poll(async () =>
            page.locator("mark.docx-review-marker.is-selected").evaluate((mark) => {
                const range = document.createRange();
                if (!mark.closest("p")) return null;
                range.selectNodeContents(mark.closest("p")!);
                range.setEndBefore(mark);
                return range.toString();
            }),
        )
        .toBe("📎🐕 ё Цена 1 250 руб.; акция ");
    await page
        .locator(".review-card.is-selected")
        .getByRole("button", { name: "Изменить фрагмент", exact: true })
        .click();
    await page
        .locator(".review-card.is-selected")
        .getByRole("button", { name: "+ слово слева", exact: true })
        .click();
    const active = page.locator(".review-card.is-selected");
    await expect(active).toHaveClass(/pending/);
    await expect(active).toContainText("акция 1 250 руб.");
    await expect(page.locator("mark.docx-review-marker.is-selected")).toHaveText(
        "акция 1 250 руб.",
    );
    await active.getByRole("button", { name: "Принять", exact: true }).click();
    await expect(page.locator(".review-card--pending")).toHaveCount(1);
    await expect(
        page.getByRole("status", { name: "Возможные оставшиеся копии суммы" }),
    ).toContainText("абзац 1");
    await page
        .locator(".review-card--pending")
        .getByRole("button", { name: "Отклонить", exact: true })
        .click();
    await expect(page.getByRole("button", { name: /Только DOCX/ })).toBeEnabled();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: /Только DOCX/ }).click();
    const file = await download;
    await file.saveAs(testInfo.outputPath("synthetic-after.docx"));
    await writeFile(testInfo.outputPath("synthetic-before.docx"), await fixture());
    const archive = await JSZip.loadAsync(await readFile((await file.path())!));
    const xml = await archive.file("word/document.xml")!.async("string");
    const text = xml.replace(/<[^>]+>/g, "");
    expect(text).toContain("📎🐕 ё Цена 1 250 руб.; [AMOUNT_1]");
    expect(text).not.toContain("акция 1 250");
});

test("DOCX selection rejects paragraph, cell and combining-grapheme boundaries", async ({
    page,
}) => {
    await detect(page);
    const select = async (kind: string) =>
        page
            .locator(".docx-viewer__surface")
            .first()
            .evaluate((surface, kind) => {
                const ps = surface.querySelectorAll("p");
                const walker = (p: Element) => {
                    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
                    return w.nextNode()!;
                };
                const range = document.createRange();
                if (kind === "grapheme") {
                    const t = walker(ps[0]!);
                    const text = t.textContent!;
                    const pos = text.indexOf("е");
                    range.setStart(t, pos);
                    range.setEnd(t, pos + 1);
                } else if (kind === "cells") {
                    const cells = Array.from(surface.querySelectorAll("p")).filter((p) =>
                        p.textContent?.includes("ячейка"),
                    );
                    range.setStart(walker(cells[0]!), 0);
                    range.setEnd(walker(cells[1]!), 3);
                } else {
                    range.setStart(walker(ps[0]!), 0);
                    range.setEnd(walker(ps[1]!), 3);
                }
                const selection = window.getSelection()!;
                selection.removeAllRanges();
                selection.addRange(range);
                surface.dispatchEvent(
                    new MouseEvent("contextmenu", { bubbles: true, clientX: 200, clientY: 200 }),
                );
            }, kind);
    await select("paragraph");
    await expect(
        page.getByRole("alert").filter({ hasText: "Выделите фрагмент внутри одного абзаца" }),
    ).toBeVisible();
    await select("cells");
    await expect(
        page.getByRole("alert").filter({ hasText: "Выделите фрагмент внутри одного абзаца" }),
    ).toBeVisible();
    await select("grapheme");
    await expect(page.getByRole("alert").filter({ hasText: "целый символ" })).toBeVisible();
});

test("DOCX identical money is independent and remaining copies warn with location", async ({
    page,
}) => {
    await detect(page);
    await page
        .locator(".review-card.is-selected")
        .getByRole("button", { name: "Принять", exact: true })
        .click();
    await expect(page.locator(".review-card--pending")).toHaveCount(1);
    await expect(
        page.getByRole("status", { name: "Возможные оставшиеся копии суммы" }),
    ).toContainText("абзац 1");
    await page
        .locator(".review-card--pending")
        .getByRole("button", { name: "Отклонить", exact: true })
        .click();
    await expect(
        page.getByRole("status", { name: "Возможные оставшиеся копии суммы" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /Только DOCX/ })).toBeEnabled();
});

test("DOCX body binding ignores repeated headers and exports only the second identical occurrence", async ({
    page,
}, testInfo) => {
    let previewRequests = 0;
    page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/apply-review") previewRequests++;
    });
    const zip = await JSZip.loadAsync(await fixture());
    const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    zip.file(
        "word/document.xml",
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p><w:r><w:t>Цена 1 250 руб.</w:t></w:r></w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Цена 1 250 руб.</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="reviewHeader"/><w:footerReference w:type="default" r:id="reviewFooter"/></w:sectPr></w:body></w:document>`,
    );
    zip.file(
        "word/header-review.xml",
        `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>КАШТАНКА ТЕСТОВЫЙ РЕЕСТР</w:t></w:r></w:p></w:hdr>`,
    );
    zip.file(
        "word/footer-review.xml",
        `<w:ftr xmlns:w="${W}"><w:p><w:r><w:t>Тестовый колонтитул</w:t></w:r></w:p></w:ftr>`,
    );
    const rels = await zip.file("word/_rels/document.xml.rels")!.async("string");
    zip.file(
        "word/_rels/document.xml.rels",
        rels.replace(
            "</Relationships>",
            `<Relationship Id="reviewHeader" Type="${R}/header" Target="header-review.xml"/><Relationship Id="reviewFooter" Type="${R}/footer" Target="footer-review.xml"/></Relationships>`,
        ),
    );
    const types = await zip.file("[Content_Types].xml")!.async("string");
    zip.file(
        "[Content_Types].xml",
        types.replace(
            "</Types>",
            '<Override PartName="/word/header-review.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/footer-review.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>',
        ),
    );
    const before = await zip.generateAsync({ type: "nodebuffer" });
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "synthetic-header.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: before,
    });
    await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
    await page.getByText("Суммы", { exact: true }).click();
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Ключи демаскировки", exact: true })).toBeEnabled();
    await page.getByRole("tab", { name: "Оригинал с пометками", exact: true }).click();
    const cards = page.locator(".review-card--amount");
    await expect(cards).toHaveCount(2);
    const surface = page.locator(".docx-viewer__surface");
    const requestsAfterPreparation = previewRequests;
    await cards.nth(1).hover();
    await expect(surface.locator("article p").nth(1).locator("mark.is-selected")).toHaveText(
        "1 250",
    );
    await expect(page.locator(".review-card.is-selected .review-card__number")).toHaveText("1");
    await expect(page.locator(".review-card--pending")).toHaveCount(2);
    const centerDistance = () =>
        surface.evaluate((element) => {
            const mark = element.querySelector("mark.is-selected")!;
            const bounds = element.getBoundingClientRect();
            const target = mark.getBoundingClientRect();
            return Math.abs(
                target.top +
                    target.height / 2 -
                    (bounds.top + element.clientTop + element.clientHeight / 2),
            );
        });
    await expect.poll(centerDistance).toBeLessThan(35);
    await surface.hover();
    await surface.evaluate((element) => {
        element.scrollTop = 0;
    });
    await cards.nth(1).hover();
    await expect.poll(centerDistance).toBeLessThan(35);
    expect(previewRequests).toBe(requestsAfterPreparation);
    await expect(page.locator(".review-card--pending")).toHaveCount(2);
    await cards.nth(1).locator(".review-card__select").click();
    await expect(surface.locator("article p")).toHaveCount(2);
    await expect(surface.locator("header p")).toHaveCount(2);
    await expect(surface.locator("article p").nth(1).locator("mark.is-selected")).toHaveText(
        "1 250",
    );
    await expect(surface.locator("article p").first().locator("mark.is-selected")).toHaveCount(0);
    await expect(page.locator(".docx-viewer__error")).toHaveCount(0);
    await page.screenshot({
        path: testInfo.outputPath("header-binding.png"),
        animations: "disabled",
    });
    // The active card moves to the top: address the original card number,
    // not its changing position in the review list.
    await cards
        .filter({ has: page.locator(".review-card__number").filter({ hasText: /^1$/ }) })
        .locator(".review-card__select")
        .click();
    await page
        .locator(".review-card.is-selected")
        .getByRole("button", { name: "Отклонить", exact: true })
        .click();
    await expect(page.locator(".review-card.is-selected .review-card__number")).toHaveText("2");
    await page
        .locator(".review-card.is-selected")
        .getByRole("button", { name: "Принять", exact: true })
        .click();
    const document = page.getByRole("button", { name: /^Только DOCX/ });
    await expect(document).toBeEnabled();
    const saved = page.waitForEvent("download");
    await document.click();
    const download = await saved;
    await download.saveAs(testInfo.outputPath("masked.docx"));
    await writeFile(testInfo.outputPath("before.docx"), before);
    const result = await JSZip.loadAsync(await readFile((await download.path())!));
    const xml = await result.file("word/document.xml")!.async("string");
    const paragraphs = await page.evaluate(
        ({ xml, W }) => {
            const doc = new DOMParser().parseFromString(xml, "application/xml");
            return [...doc.getElementsByTagNameNS(W, "p")].map((p) =>
                [...p.getElementsByTagNameNS(W, "t")].map((t) => t.textContent).join(""),
            );
        },
        { xml, W },
    );
    expect(paragraphs).toEqual(["Цена 1 250 руб.", "Цена [AMOUNT_1] руб."]);
});
