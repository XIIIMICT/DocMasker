import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

test("Word organization after a tab at paragraph 108 is highlighted, accepted and downloaded", async ({
    page,
    context,
}, info) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires an isolated synthetic stand");
    test.setTimeout(120000);
    const name = "ЗАО «Тестовый интегратор»";
    const zip = await JSZip.loadAsync(
        await readFile(new URL("./fixtures/sample.docx", import.meta.url)),
    );
    zip.file(
        "word/document.xml",
        `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${"<w:p/>".repeat(107)}<w:p><w:r><w:t xml:space="preserve">06/2010–05/2012 </w:t><w:tab/></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>ЗАО «Тестовый </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>интегратор»</w:t></w:r><w:r><w:t>, Тестоград</w:t></w:r></w:p></w:body></w:document>`,
    );
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.setInputFiles('input[accept*=".docx"]', {
        name: "synthetic-tabs.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: await zip.generateAsync({ type: "nodebuffer" }),
    });
    await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
    await page.getByText("Организации", { exact: true }).filter({ visible: true }).last().click();
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    const card = page.locator(".review-card.is-selected");
    await expect(card).toContainText(name);
    await expect(card).toContainText("абзац 108");
    await expect(card.getByRole("button", { name: "Принять", exact: true })).toBeEnabled();
    const marker = page.locator("mark.docx-review-marker.is-selected");
    await expect(marker).toHaveText(name);
    await expect(marker).toBeInViewport();
    await expect
        .poll(async () => {
            const mark = await marker.boundingBox();
            const pane = await page.locator(".docx-viewer__surface").boundingBox();
            return mark && pane
                ? Math.abs(mark.y + mark.height / 2 - pane.y - pane.height / 2)
                : 10000;
        })
        .toBeLessThan(80);
    await expect(page.getByText(/Не удалось точно сопоставить/)).toHaveCount(0);
    await expect(page.locator('[data-docx-layout="tab"]')).toHaveText("\u2003");
    await page.screenshot({
        path: info.outputPath("organization-highlight.png"),
        fullPage: true,
        animations: "disabled",
    });
    await card.getByRole("button", { name: "Принять", exact: true }).click();
    const button = page.getByRole("button", { name: /^Только DOCX/ });
    await expect(button).toBeEnabled({ timeout: 30000 });
    const event = page.waitForEvent("download");
    await button.click();
    const file = await event;
    await file.saveAs(info.outputPath("masked.docx"));
    const output = await JSZip.loadAsync(await readFile((await file.path())!));
    const xml = await output.file("word/document.xml")!.async("string");
    expect(xml).not.toContain("Тестовый");
    expect(xml).toContain("[ORGANIZATION_");
    expect(xml).toContain("w:tab");
    expect(xml).not.toContain("data-docx-layout");
});
