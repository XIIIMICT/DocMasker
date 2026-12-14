import { readFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";

const report = process.env.SECRET_UI_REPORT;
const key = "kashtanka.secret-presentation";
async function enter(page: Page) {
    await page.addInitScript(({ key }) => localStorage.setItem(key, "on"), { key });
    await page.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    await page.goto("/");
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /PDF/ }).click();
}
async function restoreSecret(page: Page) {
    await page.evaluate(
        ({ key }) => {
            localStorage.setItem(key, "on");
            window.dispatchEvent(new StorageEvent("storage", { key }));
        },
        { key },
    );
    await expect(page.locator("html")).toHaveAttribute("data-secret", "on");
}
async function shot(page: Page, name: string) {
    if (report)
        await page.screenshot({
            path: `${report}/${name}.png`,
            fullPage: true,
            animations: "disabled",
        });
}

test("secret native PDF: accepted region and scan survive exit; raster-only result has no YAML", async ({
    page,
}, info) => {
    test.setTimeout(180000);
    const fixture = process.env.SECURITY_SYNTHETIC_PDF;
    test.skip(!fixture, "Requires external synthetic native PDF");
    await enter(page);
    let review: any;
    page.on("response", async (r) => {
        if (/^\/api\/pdf-review\/[^/]+$/.test(new URL(r.url()).pathname) && r.ok())
            review = await r.json();
    });
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "synthetic-secret.pdf",
        mimeType: "application/pdf",
        buffer: await readFile(fixture!),
    });
    await page.getByRole("button", { name: /^Публичное размещение/ }).click();
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    await expect.poll(() => review?.pages?.length, { timeout: 120000 }).toBe(1);
    const candidates = review.pages[0].candidates;
    expect(candidates.length).toBeGreaterThan(1);
    await page
        .getByTestId(`pdf-card-${candidates[0].id}`)
        .getByRole("button", { name: "Принять", exact: true })
        .click();
    await shot(page, "secret-pdf-review-1920");
    await page.getByRole("button", { name: "Обычный режим" }).click();
    await expect(page.getByText("Принято: 1", { exact: true })).toBeVisible();
    await restoreSecret(page);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
    );
    await shot(page, "secret-pdf-review-390");
    await page.setViewportSize({ width: 1920, height: 1080 });
    for (const c of candidates.slice(1))
        await page
            .getByTestId(`pdf-card-${c.id}`)
            .getByRole("button", { name: "Принять", exact: true })
            .click();
    await page.getByRole("button", { name: "Сформировать PDF", exact: true }).click();
    const button = page.getByRole("button", { name: "Скачать PDF", exact: true });
    await expect(button).toBeEnabled({ timeout: 30000 });
    await shot(page, "secret-pdf-result-1920");
    await page.getByRole("button", { name: "Обычный режим" }).click();
    await expect(button).toBeEnabled();
    await restoreSecret(page);
    expect(await page.getByRole("button", { name: /Только ключи/ }).count()).toBe(0);
    const downloaded = page.waitForEvent("download");
    await button.click();
    const output = await downloaded;
    await output.saveAs(info.outputPath("secret-masked.pdf"));
    expect((await readFile((await output.path())!)).subarray(0, 5).toString()).toBe("%PDF-");
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, "secret-pdf-result-390");
});

test("secret native OCR: unsaved correction, scan, acknowledgement and selected destination survive presentation change", async ({
    page,
}) => {
    test.setTimeout(180000);
    const fixture = process.env.PDF_TO_DOCX_ACCEPTANCE_FILE;
    test.skip(!fixture, "Requires synthetic table scan");
    await enter(page);
    await page.getByRole("button", { name: "Распознать скан в Word или Excel" }).click();
    await page.getByRole("tab", { name: "Word + YAML", exact: true }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "synthetic-secret-ocr.pdf",
        mimeType: "application/pdf",
        buffer: await readFile(fixture!),
    });
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    const bulk = page.getByRole("button", {
        name: "Принять распознанный текст всего документа",
        exact: true,
    });
    await expect(bulk).toBeEnabled({ timeout: 120000 });
    await page.getByRole("button", { name: "Заменить", exact: true }).click();
    const input = page.getByRole("textbox", { name: "Значение ячейки OCR", exact: true });
    await input.fill("Синтетическая правка для проверки сохранения");
    await page.getByRole("button", { name: "Обычный режим" }).click();
    await expect(input).toHaveValue("Синтетическая правка для проверки сохранения");
    await expect(bulk).toBeDisabled();
    await restoreSecret(page);
    await expect(input).toHaveValue("Синтетическая правка для проверки сохранения");
    await shot(page, "secret-ocr-edit-1920");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
    );
    await shot(page, "secret-ocr-edit-390");
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.getByRole("button", { name: "Отменить", exact: true }).click();
    await bulk.click();
    await page.getByRole("button", { name: "Обычный режим" }).click();
    const ack = page.getByRole("checkbox").filter({ visible: true }).last();
    await expect(ack).toBeChecked();
    await restoreSecret(page);
    await expect(ack).toBeChecked();
    await expect(
        page.getByRole("button", {
            name: "Создать Word и перейти к проверке маскировки",
            exact: true,
        }),
    ).toBeEnabled();
    await shot(page, "secret-ocr-ready-1920");
});
