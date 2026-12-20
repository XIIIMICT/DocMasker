import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

import { SAMPLE_DOCX, SAMPLE_MASKED_DOCX, switchMode } from "./_helpers";
import { DATA_FILE_INPUT } from "./helpers/selectors";

test("на демаскировке выбранный файл данных даёт кнопку удаления", async ({ page }) => {
    await page.goto("/");
    await switchMode(page, "Демаскировка");
    // Attach a .docx to the hidden data input.
    await page.setInputFiles(DATA_FILE_INPUT, SAMPLE_DOCX);
    await expect(page.getByRole("button", { name: "Удалить файл" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Выбрать файл данных" })).toHaveCount(0);
});

test("подтверждённый Word содержит плейсхолдеры ровно по одному разу", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await page.setInputFiles(DATA_FILE_INPUT, SAMPLE_DOCX);
    await page.getByRole("button", { name: "Замаскировать" }).click();
    const review = page.getByRole("region", { name: "Проверка документа" });
    const accept = review.getByRole("button", { name: "Принять показанные" });
    await expect(accept).toBeEnabled({ timeout: 60_000 });
    await accept.click();
    const confirm = review.getByRole("button", { name: "Подтвердить и подготовить документ" });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    const download = review.getByRole("button", { name: "Скачать документ" });
    await expect(download).toBeVisible({ timeout: 60_000 });
    const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
    const archive = await JSZip.loadAsync(await readFile(await file.path()));
    const xml = await archive.file("word/document.xml")?.async("string");
    expect(xml?.split("[PERSON_1]").length).toBe(2);
    expect(xml?.split("[PHONE_1]").length).toBe(2);
});

test("демаскировка файла сообщает неприменённые ключи", async ({ page }) => {
    await page.goto("/");
    await switchMode(page, "Демаскировка");
    await page.setInputFiles(DATA_FILE_INPUT, SAMPLE_MASKED_DOCX);
    await page.getByRole("tab", { name: "Ключи демаскировки" }).click();
    // The first two keys exist in the masked fixture; the third does not.
    await page
        .getByRole("textbox", { name: "Ключи демаскировки" })
        .fill(
            "Физлица:\n  - Иван Петров\nНомера телефонов:\n  - '+7 900 123-45-67'\nОрганизации:\n  - ООО «Рога и копыта»",
        );
    await page.getByRole("button", { name: "Демаскировать" }).click();
    await expect(
        page
            .locator(".docx-viewer__surface iframe")
            .last()
            .contentFrame()
            .locator("mark.docx-marker")
            .last(),
    ).toBeVisible({
        timeout: 30000,
    });

    const stats = page.locator(".editor-pane__stats");
    await expect(stats).toBeVisible({ timeout: 10000 });
    await stats.focus();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toContainText("Не применено 1:", { timeout: 10000 });
    await expect(tooltip).toContainText("- ООО «Рога и копыта»;");
});

test("решения Word сохраняются после перезагрузки и изменение отзывает результат", async ({
    page,
}) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await page.setInputFiles(DATA_FILE_INPUT, SAMPLE_DOCX);
    await page.getByRole("button", { name: "Замаскировать" }).click();
    const review = page.getByRole("region", { name: "Проверка документа" });
    const accept = review.getByRole("button", { name: "Принять показанные" });
    await expect(accept).toBeEnabled({ timeout: 60_000 });
    await accept.click();
    await expect(review).toContainText("Принято 2");
    const confirm = review.getByRole("button", { name: "Подтвердить и подготовить документ" });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(review.getByRole("button", { name: "Скачать документ" })).toBeVisible({
        timeout: 60_000,
    });
    await page.reload();
    await expect(review).toContainText("Принято 2", { timeout: 30_000 });
    await review.getByRole("button", { name: "Отклонить", exact: true }).first().click();
    await expect(review.getByRole("button", { name: "Скачать документ" })).toHaveCount(0);
    await expect(confirm).toBeVisible();
});
