import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";

const id = "00000000-0000-4000-8000-000000000001";
const heading = "Н аименование работ 6 и затрат, единица измерения";
const bulkTitle = "Принять распознанный текст всего документа";
const createTitle = "Создать Excel и перейти к проверке маскировки";

/** Controlled OCR outcomes test workflow failures; downstream XLSX review is real. */
async function openDocument(
    page: Page,
    failed = false,
    spellingFailure = false,
    destination: "Word" | "Excel" = "Excel",
) {
    await page.route(`**/api/pdf-to-docx`, (route) =>
        route.fulfill({
            status: 202,
            json: {
                job_id: id,
                status: "queued",
                status_url: `/api/jobs/${id}`,
                result_url: `/api/jobs/${id}/result`,
            },
        }),
    );
    await page.route(`**/api/jobs/${id}`, (route) =>
        route.fulfill({
            json: {
                job_id: id,
                status: "succeeded",
                progress: 100,
                result_url: `/api/jobs/${id}/result`,
            },
        }),
    );
    await page.route(`**/api/pdf-to-docx/${id}`, (route) =>
        route.fulfill({
            json: {
                analysis_id: id,
                source_sha256: "a".repeat(64),
                pages: [1, 2, 3].map((page) => ({
                    page,
                    width: 100,
                    height: 100,
                    raster_sha256: String(page).repeat(64),
                    status: failed && page === 3 ? "error" : "ready",
                    warnings: [],
                    blocks: [
                        {
                            kind: "paragraph",
                            text:
                                page === 2
                                    ? heading
                                    : destination === "Word"
                                      ? "Синтетический договор"
                                      : "догов0р",
                        },
                    ],
                })),
            },
        }),
    );
    await page.route(`**/api/pdf-to-docx/${id}/pages/*`, (route) =>
        route.fulfill({
            contentType: "image/png",
            body: Buffer.from(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==",
                "base64",
            ),
        }),
    );
    if (spellingFailure)
        await page.route("**/api/pdf-to-docx/spelling", (route) =>
            route.fulfill({ status: 503, json: {} }),
        );
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.getByRole("button", { name: "Распознать скан в Word или Excel" }).click();
    await page.getByRole("tab", { name: `${destination} + YAML`, exact: true }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "synthetic.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-synthetic-workflow"),
    });
    const profile = page.getByRole("region", { name: "Профиль маскирования", exact: true });
    await profile.getByRole("button", { name: "Начать анализ", exact: true }).click();
    await expect(page.getByRole("button", { name: bulkTitle, exact: true })).toBeEnabled();
}

test.beforeEach(async ({ page, context }) => {
    test.setTimeout(90000);
    page.setDefaultTimeout(10000);
    test.skip(
        process.env.AUTH_ACCESS_MODE !== "temporary",
        "Requires isolated local temporary entry",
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
});

test("Word document acceptance retains reversible heading patches and undo resets only that page", async ({
    page,
}) => {
    await openDocument(page, false, false, "Word");
    await page.getByRole("button", { name: bulkTitle, exact: true }).click();
    await page.getByRole("button", { name: "Следующая", exact: true }).click();
    const field = page.getByRole("textbox", { name: "Значение ячейки OCR", exact: true });
    await expect(field).toHaveValue("Наименование работ и затрат, единица измерения");
    await page.getByRole("button", { name: "Отменить автоисправления", exact: true }).click();
    await expect(field).toHaveValue(heading);
    await expect(page.getByRole("checkbox")).not.toBeChecked();
    await expect(
        page.getByRole("button", {
            name: "Создать Word и перейти к проверке маскировки",
            exact: true,
        }),
    ).toBeDisabled();
    // The cancelled automatic edit must not immediately return from a late check.
    await page.waitForTimeout(650);
    await expect(field).toHaveValue(heading);
});

test("all-document OCR acceptance corrects unvisited text, preserves explicit masks and opens real XLSX review directly", async ({
    page,
}, info) => {
    const workbook = await readFile(new URL("./fixtures/review-attributes.xlsx", import.meta.url));
    const sha = createHash("sha256").update(workbook).digest("hex");
    const zip = new JSZip().file("recognized.xlsx", workbook).file(
        "handoff.json",
        JSON.stringify({
            version: 1,
            source_sha256: sha,
            candidates: [],
            money_review: { source_sha256: sha, decisions: [], manual: [] },
        }),
    );
    const body = await zip.generateAsync({ type: "nodebuffer" });
    let corrected: any;
    let analyses = 0;
    page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/review-xlsx") analyses++;
    });
    await page.route(`**/api/pdf-to-docx/${id}/xlsx`, (route) => {
        corrected = route.request().postDataJSON();
        return route.fulfill({ contentType: "application/zip", body });
    });
    await openDocument(page);
    await page
        .getByText(
            "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
            { exact: true },
        )
        .click();
    await expect(page.getByRole("button", { name: createTitle, exact: true })).toBeDisabled();
    await expect(
        page.getByRole("status").filter({ hasText: "Осталось принять страниц: 2 из 3" }),
    ).toBeVisible();
    await page.getByRole("button", { name: bulkTitle, exact: true }).click();
    await expect(page.getByRole("button", { name: createTitle, exact: true })).toBeEnabled();
    await expect(page.getByText(/OCR-текст принят. Маски ещё не подтверждены/)).toBeVisible();
    await page.screenshot({ path: info.outputPath("all-text-accepted.png"), fullPage: true });
    for (const theme of ["Светлая", "Тёмная"]) {
        await page.getByRole("tab", { name: theme, exact: true }).click();
        for (const [width, height] of [
            [1366, 768],
            [390, 844],
        ]) {
            await page.setViewportSize({ width, height });
            for (const name of [bulkTitle, createTitle]) {
                const bounds = await page.getByRole("button", { name, exact: true }).boundingBox();
                expect(bounds).not.toBeNull();
                expect(bounds!.x).toBeGreaterThanOrEqual(0);
                expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
                expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height);
            }
            await page.screenshot({
                path: info.outputPath(`accepted-${theme}-${width}.png`),
                fullPage: true,
            });
        }
        await page.setViewportSize({ width: 1920, height: 1080 });
    }
    await page.getByRole("button", { name: createTitle, exact: true }).click();
    await expect.poll(() => analyses).toBe(1);
    expect(corrected.pages.every((p: any) => p.checked)).toBe(true);
    expect(corrected.pages[1].blocks[0].text).toBe(
        "Наименование работ и затрат, единица измерения",
    );
    expect(corrected.pages[2].blocks[0].text).toBe("договор");
    await expect(
        page.getByRole("heading", { name: "Профиль маскирования", exact: true }),
    ).not.toBeVisible();
    const accept = page.getByRole("button", { name: "Принять все оставшиеся", exact: true });
    await expect(accept).toBeEnabled({ timeout: 30000 });
    await page.screenshot({ path: info.outputPath("xlsx-review-pending.png"), fullPage: true });
    await accept.click();
    const document = page.getByRole("button", { name: /^Только XLSX/ });
    await expect(document).toBeEnabled({ timeout: 30000 });
    const downloaded = page.waitForEvent("download");
    await document.click();
    expect(await (await downloaded).failure()).toBeNull();
    await expect(page.getByRole("button", { name: /^Только ключи/ })).toBeEnabled();
    await expect(page.getByRole("button", { name: /XLSX \+ ключи в ZIP/ })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Печать", exact: true })).toBeEnabled();
    await expect(
        page.getByRole("button", { name: "Подготовить письмо", exact: true }),
    ).toBeEnabled();
    await page.screenshot({ path: info.outputPath("xlsx-final-actions.png"), fullPage: true });
});

test("unsaved edit blocks document acceptance; OCR error needs manual review even when spelling fails", async ({
    page,
}) => {
    await openDocument(page, true, true);
    const bulk = page.getByRole("button", { name: bulkTitle, exact: true });
    await page.getByRole("button", { name: "Заменить", exact: true }).click();
    await page
        .getByRole("textbox", { name: "Значение ячейки OCR", exact: true })
        .fill("Ручная правка");
    await expect(bulk).toBeDisabled();
    await page.getByRole("button", { name: "Отменить", exact: true }).click();
    await bulk.click();
    await expect(
        page.getByText("Ошибка OCR: исправьте содержимое по скану и завершите ручную проверку.", {
            exact: true,
        }),
    ).toBeVisible();
    await expect(page.getByRole("checkbox")).not.toBeChecked();
    await expect(page.getByRole("button", { name: createTitle, exact: true })).toBeDisabled();
    await expect(page.getByText(/Проверка орфографии выполнена не полностью/)).toBeVisible();
    await page
        .getByText(
            "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
            { exact: true },
        )
        .click();
    await expect(page.getByRole("button", { name: createTitle, exact: true })).toBeEnabled();
});
