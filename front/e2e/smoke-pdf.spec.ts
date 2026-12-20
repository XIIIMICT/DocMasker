import { readFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";

import { switchMode } from "./_helpers";
import { DATA_FILE_INPUT } from "./helpers/selectors";

const REVIEW = "11111111-1111-4111-8111-111111111111";
const OUTPUT = "22222222-2222-4222-8222-222222222222";

async function syntheticPdf(page: Page): Promise<Buffer> {
    const source = await page.context().newPage();
    try {
        await source.setContent(
            '<!doctype html><html><body style="font: 36px sans-serif">TEST DOCUMENT 12345</body></html>',
        );
        return await source.pdf({ format: "A4" });
    } finally {
        await source.close();
    }
}

test("PDF review saves decisions, restores the draft and exports only checked pages", async ({
    page,
}) => {
    let revision = 0;
    let draft: Record<string, unknown> | null = null;
    let holdSave = false;
    const releaseSave = Promise.withResolvers<void>();
    const actions: Record<string, unknown>[] = [];
    const raster = "a".repeat(64);
    const candidate = {
        id: "p1-c1",
        page: 1,
        label: "person",
        label_title: "Физлица",
        text: "Учебный текст",
        raster_sha256: raster,
        regions: [[10, 10, 30, 30]],
    };
    const review = {
        analysis_id: "analysis",
        source_sha256: "source",
        runtime_digest: "runtime",
        selected_types: ["person"],
        pages: [
            {
                page: 1,
                width: 200,
                height: 200,
                raster_sha256: raster,
                ocr_status: "ready",
                candidates: [candidate],
                blocks: [],
            },
        ],
    };
    await page.route("**/api/pdf/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        const method = route.request().method();
        if (path === "/api/pdf/features")
            return route.fulfill({
                json: { mask: true, convert: true, basic: true, enhanced: false, strict: false },
            });
        if (path === "/api/pdf/reviews" && method === "POST")
            return route.fulfill({
                status: 202,
                json: { job_id: REVIEW, status_url: `/api/pdf/jobs/${REVIEW}` },
            });
        if (path === `/api/pdf/jobs/${REVIEW}/draft`) {
            if (method === "PUT") {
                const body = route.request().postDataJSON() as {
                    revision: number;
                    draft: Record<string, unknown>;
                };
                if (body.revision !== revision)
                    return route.fulfill({
                        status: 409,
                        json: { code: "pdf_draft_conflict", detail: "Конфликт." },
                    });
                if (holdSave) await releaseSave.promise;
                draft = body.draft;
                revision += 1;
            }
            return route.fulfill({ json: { revision, draft } });
        }
        if (path === `/api/pdf/jobs/${REVIEW}/actions` && method === "POST") {
            actions.push(route.request().postDataJSON() as Record<string, unknown>);
            return route.fulfill({
                status: 202,
                json: { job_id: OUTPUT, status_url: `/api/pdf/jobs/${OUTPUT}` },
            });
        }
        if (path.endsWith("/page-0001.png"))
            return route.fulfill({
                contentType: "image/png",
                body: Buffer.from(
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lGcAAAAASUVORK5CYII=",
                    "base64",
                ),
            });
        if (path === `/api/pdf/jobs/${REVIEW}` || path === `/api/pdf/jobs/${OUTPUT}`)
            return route.fulfill({
                json: {
                    job_id: path.endsWith(REVIEW) ? REVIEW : OUTPUT,
                    kind: "review_pdf",
                    status: "succeeded",
                    phase: "completed",
                    progress: 100,
                    error_code: null,
                    error_detail: null,
                    processing_profile: "basic",
                    review: path.endsWith(REVIEW) ? review : null,
                },
            });
        return route.abort();
    });
    await page.goto("/");
    await page.getByRole("radio", { name: "PDF · скан" }).click();
    await page.locator('input[type="file"][accept*=".pdf"]').setInputFiles({
        name: "scan.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-synthetic"),
    });
    await page.getByRole("button", { name: "Начать распознавание" }).click();
    await expect(page.getByRole("heading", { name: /Найденные области/ })).toBeVisible();
    await page.getByRole("button", { name: "Подтвердить и подготовить PDF" }).click();
    await expect(page.locator(".pdf-workspace__error")).toContainText(
        "Подтвердите проверку каждой страницы",
    );
    expect(actions).toHaveLength(0);
    await expect.poll(() => revision).toBeGreaterThan(0);
    holdSave = true;
    await page.getByRole("button", { name: "Принять", exact: true }).click();
    await page.getByRole("checkbox", { name: /Я проверил страницу/ }).check();
    const close = page.getByRole("button", { name: "Вернуться к файлу" });
    await close.click();
    await expect(close).toBeDisabled();
    expect(draft).not.toBeNull();
    holdSave = false;
    releaseSave.resolve();
    await page.getByRole("button", { name: "Вернуться к проверке PDF" }).click();
    await expect(page.getByRole("checkbox", { name: /Я проверил страницу/ })).toBeChecked();
    await page.getByRole("button", { name: "Подтвердить и подготовить PDF" }).click();
    await expect(page.getByRole("button", { name: "Скачать PDF" })).toBeVisible();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toBeDefined();
    expect(actions[0]!.draft_revision).toBe(revision);
    expect((actions[0]!.request as { manual_reviewed: number[] }).manual_reviewed).toEqual([1]);
});

test("real PDF handler masks a reviewed region and recovers the visible page", async ({ page }) => {
    test.setTimeout(180_000);
    const original = await syntheticPdf(page);
    await page.goto("/");
    await page.getByRole("radio", { name: "PDF · скан" }).click();
    await page.locator('input[type="file"][accept*=".pdf"]').setInputFiles({
        name: "synthetic.pdf",
        mimeType: "application/pdf",
        buffer: original,
    });
    const start = page.getByRole("button", { name: "Начать распознавание" });
    await expect(start).toBeEnabled({ timeout: 30_000 });
    await start.click();
    const review = page.getByRole("region", { name: "Проверка PDF" });
    await expect(review.getByRole("heading", { name: /Найденные области/ })).toBeVisible({
        timeout: 120_000,
    });
    await review.getByRole("button", { name: "Принять на странице" }).click();
    const manual = review.getByRole("group", { name: "Ручная область" });
    for (const [label, value] of [
        ["X1", "30"],
        ["Y1", "30"],
        ["X2", "250"],
        ["Y2", "90"],
    ] as const) {
        await manual.getByRole("spinbutton", { name: label }).fill(value);
    }
    await manual.getByRole("button", { name: "Добавить область" }).click();
    await review.getByRole("checkbox", { name: /Я проверил страницу/ }).check();
    await review.getByRole("checkbox", { name: /Создать отдельные ключи/ }).check();
    await review.getByRole("button", { name: "Подтвердить и подготовить PDF" }).click();
    const downloadPdf = review.getByRole("button", { name: "Скачать PDF" });
    await expect(downloadPdf).toBeVisible({ timeout: 120_000 });
    const [masked] = await Promise.all([page.waitForEvent("download"), downloadPdf.click()]);
    const [keys] = await Promise.all([
        page.waitForEvent("download"),
        review.getByRole("button", { name: "Скачать ключи", exact: true }).click(),
    ]);
    await switchMode(page, "Демаскировка");
    await page.locator(DATA_FILE_INPUT).setInputFiles([
        {
            name: "masked.pdf",
            mimeType: "application/pdf",
            buffer: await readFile(await masked.path()),
        },
        {
            name: "keys.yaml",
            mimeType: "application/yaml",
            buffer: await readFile(await keys.path()),
        },
    ]);
    const recover = page.getByRole("button", { name: "Демаскировать", exact: true });
    await expect(recover).toBeEnabled();
    await recover.click();
    const save = page.getByRole("button", { name: "Скачать файл" });
    await expect(save).toBeEnabled({ timeout: 120_000 });
    const [restored] = await Promise.all([page.waitForEvent("download"), save.click()]);
    const bytes = await readFile(await restored.path());
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(bytes).not.toEqual(original);
});

test("real PDF OCR exports corrected Word and hands it to Office review", async ({ page }) => {
    test.setTimeout(180_000);
    const original = await syntheticPdf(page);
    await page.goto("/");
    await page.getByRole("radio", { name: "PDF · скан" }).click();
    await page.getByRole("radio", { name: "Word", exact: true }).click();
    await page.locator('input[type="file"][accept*=".pdf"]').setInputFiles({
        name: "synthetic.pdf",
        mimeType: "application/pdf",
        buffer: original,
    });
    const start = page.getByRole("button", { name: "Начать распознавание" });
    await expect(start).toBeEnabled({ timeout: 30_000 });
    await start.click();
    const review = page.getByRole("region", { name: "Проверка PDF" });
    const text = review.getByRole("textbox", { name: "Текст" }).first();
    await expect(text).toBeVisible({ timeout: 120_000 });
    await text.fill("Corrected synthetic text");
    await review.getByRole("checkbox", { name: /Я проверил страницу/ }).check();
    await review.getByRole("button", { name: "Подготовить распознанный файл" }).click();
    const download = review.getByRole("button", { name: "Скачать распознанный файл" });
    await expect(download).toBeVisible({ timeout: 120_000 });
    const [document] = await Promise.all([page.waitForEvent("download"), download.click()]);
    const archive = await JSZip.loadAsync(await readFile(await document.path()));
    const body = await archive.file("word/document.xml")?.async("string");
    expect(body).toContain("Corrected synthetic text");
    await review.getByRole("button", { name: "Передать на маскирование" }).click();
    await expect(page.getByRole("region", { name: "Проверка документа" })).toBeVisible({
        timeout: 120_000,
    });
});

test("real PDF OCR exports Excel text safely and hands it to Office review", async ({ page }) => {
    test.setTimeout(180_000);
    const original = await syntheticPdf(page);
    await page.goto("/");
    await page.getByRole("radio", { name: "PDF · скан" }).click();
    await page.getByRole("radio", { name: "Excel", exact: true }).click();
    await page.locator('input[type="file"][accept*=".pdf"]').setInputFiles({
        name: "synthetic.pdf",
        mimeType: "application/pdf",
        buffer: original,
    });
    const start = page.getByRole("button", { name: "Начать распознавание" });
    await expect(start).toBeEnabled({ timeout: 30_000 });
    await start.click();
    const review = page.getByRole("region", { name: "Проверка PDF" });
    const text = review.getByRole("textbox", { name: "Текст" }).first();
    await expect(text).toBeVisible({ timeout: 120_000 });
    await text.fill("=2+2");
    await review.getByRole("checkbox", { name: /Я проверил страницу/ }).check();
    await review.getByRole("button", { name: "Подготовить распознанный файл" }).click();
    const download = review.getByRole("button", { name: "Скачать распознанный файл" });
    await expect(download).toBeVisible({ timeout: 120_000 });
    const [workbook] = await Promise.all([page.waitForEvent("download"), download.click()]);
    const archive = await JSZip.loadAsync(await readFile(await workbook.path()));
    const sheet = await archive.file("xl/worksheets/sheet1.xml")?.async("string");
    expect(sheet).toContain("=2+2");
    expect(sheet).toContain('t="inlineStr"');
    expect(sheet).not.toMatch(/<f(?:\s|>)/);
    await review.getByRole("button", { name: "Передать на маскирование" }).click();
    const office = page.getByRole("region", { name: "Проверка документа" });
    await expect(office).toContainText("XLSX", { timeout: 120_000 });
});
