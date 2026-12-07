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
    await page.goto("/");
    const guide = page.getByRole("button", { name: "Закрыть инструкцию" });
    if (await guide.count()) await guide.click();
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "money-synthetic.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: Buffer.from(await fixture()),
    });
});

async function detect(page: Page) {
    await page.locator(".docx-review__amount-control").click();
    await page.getByRole("button", { name: "Начать проверку предложений" }).click();
    await expect(page.locator(".review-card--amount")).toHaveCount(2);
    // Initial preview owns the busy state until its keys are available.
    await expect(page.getByRole("tab", { name: "Ключи демаскировки", exact: true })).toBeEnabled();
    await page.getByRole("tab", { name: "Оригинал с пометками", exact: true }).click();
    await expect(page.locator(".docx-viewer__surface p")).toHaveCount(4);
}

test("DOCX acceptance waits for preview and the first ready click accepts", async ({ page }) => {
    let releasePreview!: () => void;
    const previewGate = new Promise<void>((resolve) => {
        releasePreview = resolve;
    });
    await page.route("**/api/apply-review", async (route) => {
        const response = await route.fetch();
        await previewGate;
        await route.fulfill({ response });
    });
    try {
        await page.locator(".docx-review__amount-control").click();
        await page.getByRole("button", { name: "Начать проверку предложений" }).click();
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
        releasePreview();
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
        releasePreview();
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
