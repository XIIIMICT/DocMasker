import { readFile, writeFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";

import type { Box, PdfReview } from "../src/features/pdf-ocr/model";

async function draw(page: Page, box: Box, width: number, height: number) {
    const overlay = page.getByRole("group", { name: "Области страницы 1", exact: true });
    const bounds = (await overlay.boundingBox())!;
    await page.mouse.move(
        bounds.x + (box[0] / width) * bounds.width,
        bounds.y + (box[1] / height) * bounds.height,
    );
    await page.mouse.down();
    await page.mouse.move(
        bounds.x + (box[2] / width) * bounds.width,
        bounds.y + (box[3] / height) * bounds.height,
        { steps: 8 },
    );
    await page.mouse.up();
}

test("PDF: one explicit full-address mask replaces partial findings, keeps complete text and downloads safely", async ({
    page,
    context,
}, info) => {
    test.setTimeout(180000);
    page.setDefaultTimeout(15000);
    const source = process.env.PDF_OCR_MERGE_FILE;
    test.skip(
        !source || process.env.AUTH_ACCESS_MODE !== "temporary",
        "Set the synthetic address scan and temporary entry",
    );
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(303);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "synthetic-address.pdf",
        mimeType: "application/pdf",
        buffer: await readFile(source!),
    });
    await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
    await page.getByText("Адреса", { exact: true }).filter({ visible: true }).last().click();
    await expect(page.getByRole("checkbox", { name: "Адреса", exact: true })).toBeChecked();
    const analyzed = page.waitForResponse(
        (response) => response.ok() && /\/api\/pdf-review\/[^/]+$/.test(response.url()),
        { timeout: 120000 },
    );
    const submitted = page.waitForResponse(
        (response) =>
            response.request().method() === "POST" && response.url().endsWith("/api/review-pdf"),
    );
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    expect((await submitted).status()).toBe(202);
    const response = await analyzed;
    const review = (await response.json()) as PdfReview;
    const metadata = review.pages[0];
    expect(metadata.words?.length).toBeGreaterThan(10);
    const first = metadata.candidates.find((c) => c.box[1] < 350)!;
    expect(first).toBeDefined();
    expect(metadata.candidates.some((c) => c.box[1] > 450)).toBe(true);
    const card = page.getByTestId(`pdf-card-${first.id}`);
    await card.getByRole("button", { name: /^Стр\. 1/ }).click();
    await expect(card.getByRole("button", { name: "Принять", exact: true })).toBeEnabled();
    // Turn the existing address into a partial proposal, then cover it and the missed suffix.
    await card.getByRole("button", { name: "Изменить область", exact: true }).click();
    await draw(
        page,
        [first.box[0], first.box[1], first.box[0] + 130, first.box[3]],
        metadata.width,
        metadata.height,
    );
    await expect(card).toContainText("На проверке");
    await page.getByRole("button", { name: "Добавить ручную маску", exact: true }).click();
    await draw(page, [60, 185, 1200, 310], metadata.width, metadata.height);
    const manual = page.locator('[data-testid^="pdf-card-manual-"]');
    const text = manual.getByRole("textbox", { name: "Полный текст области — сверьте со сканом" });
    await expect(text).toHaveValue(/Москва.*Тестовая.*17.*корпус.*помещение/s);
    await expect(manual).toContainText(
        "При принятии найденные внутри фрагменты войдут в одну общую маску",
    );
    await expect(
        page.getByRole("button", { name: "Сформировать PDF", exact: true }),
    ).toBeDisabled();
    await page.screenshot({ path: info.outputPath("full-address-pending.png"), fullPage: true });
    await manual.getByRole("button", { name: "Принять общую область", exact: true }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Принятые предложения/ })).toContainText("1");
    // The following occurrence is selected/centered as in Word/Excel.
    const pending = page.locator('[data-testid^="pdf-card-"]').filter({ hasText: "На проверке" });
    expect(await pending.count()).toBeGreaterThan(0);
    for (let i = 0; i < 20 && (await pending.count()); i++)
        await pending.first().getByRole("button", { name: "Отклонить", exact: true }).click();
    const applied = page.waitForRequest((request) =>
        request.url().endsWith("/api/apply-pdf-review"),
    );
    await page.getByRole("button", { name: "Сформировать PDF", exact: true }).click();
    const request = (await applied).postDataJSON();
    const merged = request.decisions.filter((c: any) => c.merged_into);
    expect(merged.length).toBeGreaterThan(0);
    const full = request.decisions.find((c: any) => c.id === merged[0].merged_into);
    expect(full.text).toMatch(/Москва.*Тестовая.*17.*корпус.*помещение/s);
    expect(full.decision).toBe("accepted");
    await expect(page.getByRole("button", { name: "Скачать PDF", exact: true })).toBeEnabled({
        timeout: 30000,
    });
    const downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать PDF", exact: true }).click();
    await (await downloaded).saveAs(info.outputPath("masked.pdf"));
    await writeFile(info.outputPath("decisions.json"), JSON.stringify(request));
    await writeFile(info.outputPath("review.json"), JSON.stringify(review));
    const image = await context.request.get(`/api/pdf-review/${request.job_id}/pages/1`);
    await writeFile(info.outputPath("canonical.png"), await image.body());
    // Direct requests cannot replace a finding by a missing or undersized owner.
    const forged = structuredClone(request);
    forged.decisions.find((c: any) => c.merged_into).merged_into = "manual-nonexistent";
    const refused = await context.request.post("/api/apply-pdf-review", {
        data: forged,
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
    });
    expect(refused.status()).toBe(422);
    expect((await refused.json()).code).toBe("pdf_region_conflict");
    await page.getByRole("tab", { name: "Шаг 2", exact: true }).click();
    await page.getByRole("button", { name: /Принятые предложения/ }).click();
    await page.getByRole("button", { name: `Стр. 1 · ${full.text}`, exact: true }).click();
    const combined = page.getByTestId(`pdf-card-${full.id}`);
    await expect(combined).toContainText("Одна общая маска");
    await page.screenshot({ path: info.outputPath("full-address-accepted.png"), fullPage: true });
    await combined.getByRole("button", { name: "Изменить область", exact: true }).click();
    await draw(page, [60, 185, 250, 240], metadata.width, metadata.height);
    await expect(card).toContainText("На проверке");
    await expect(combined).toContainText("На проверке");
    await expect(page.getByRole("tab", { name: "Шаг 3", exact: true })).toBeDisabled();
    await expect(combined.getByRole("button", { name: "Принять", exact: true })).toBeDisabled();
    await combined.getByRole("button", { name: "Объединить области", exact: true }).click();
    await expect(combined).toContainText("На проверке");
    await combined.getByRole("button", { name: "Принять общую область", exact: true }).click();
    await expect(card).toHaveCount(0);
});
