import { readFile, writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

test("PDF: separate numeric rows never form a passport, correct passport is masked", async ({
    page,
    context,
}, info) => {
    test.setTimeout(180000);
    const source = process.env.PDF_OCR_ROW_BOUNDARIES_FILE;
    test.skip(
        process.env.AUTH_ACCESS_MODE !== "temporary" || !source,
        "Requires temporary entry and the synthetic row-boundaries PDF",
    );
    const login = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(login.status()).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "synthetic-row-boundaries.pdf",
        mimeType: "application/pdf",
        buffer: await readFile(source!),
    });
    await page.getByRole("button", { name: /^Публичное размещение/ }).click();
    await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
    const passport = page.getByRole("checkbox", { name: "Паспорт РФ", exact: true });
    await expect(passport).not.toBeChecked();
    await passport.focus();
    await passport.press("Space");
    await expect(passport).toBeChecked();
    const metadata = page.waitForResponse(
        (r) => r.ok() && /^\/api\/pdf-review\/[^/]+$/.test(new URL(r.url()).pathname),
    );
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    const response = await metadata;
    const review = await response.json();
    expect(review.pipeline_version).toBe("pdf-raster-entities-v3");
    expect(review.selected_types).toEqual(["passport_ru"]);
    expect(review.pages).toHaveLength(1);
    expect(review.pages[0].ocr_status).toBe("ready");
    const items = review.pages[0].candidates;
    expect(items).toHaveLength(1);
    expect(items[0].label).toBe("passport_ru");
    expect(items[0].text.replaceAll(/\s/g, "")).toBe("0001000001");
    expect(items[0].regions).toHaveLength(1);
    const job = new URL(response.url()).pathname.split("/").at(-1)!;
    const raster = await context.request.get(`/api/pdf-review/${job}/pages/1`);
    expect(raster.ok()).toBe(true);
    await writeFile(info.outputPath("source.png"), await raster.body());
    await writeFile(info.outputPath("review.json"), JSON.stringify(review));
    await page.screenshot({ path: info.outputPath("review.png"), fullPage: true });
    const accept = page
        .getByTestId(`pdf-card-${items[0].id}`)
        .getByRole("button", { name: "Принять", exact: true });
    await expect(accept).toBeEnabled();
    await accept.click();
    await page.getByRole("button", { name: "Сформировать PDF", exact: true }).click();
    const download = page.getByRole("button", { name: "Скачать PDF", exact: true });
    await expect(download).toBeEnabled({ timeout: 30000 });
    const event = page.waitForEvent("download");
    await download.click();
    await (await event).saveAs(info.outputPath("masked.pdf"));
});
