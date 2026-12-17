import { readFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";

import { MASK_DATA, switchMode } from "./_helpers";
import { expectNoWcagViolations } from "./helpers/a11y";

const reviewName = "Проверить замены";
const downloadResult = "Скачать результат маскировки";
const downloadKeys = "Скачать ключи демаскировки";

function button(page: Page, name: string) {
    return page.getByRole("button", { name, exact: true });
}

async function mask(page: Page, input: string, txt = false) {
    await page.goto("/");
    if (txt) {
        await page.locator('input[type="file"][accept*=".txt"]').setInputFiles({
            name: "review.txt",
            mimeType: "text/plain",
            buffer: Buffer.from(input),
        });
        await expect(page.getByRole("textbox", { name: MASK_DATA })).toHaveValue(
            input.replaceAll("\r\n", "\n"),
        );
    } else {
        await page.getByRole("textbox", { name: MASK_DATA }).fill(input);
    }
    await button(page, txt ? "Начать анализ" : "Замаскировать").click();
    await expect(
        txt ? page.getByRole("region", { name: "Проверка замен" }) : button(page, reviewName),
    ).toBeVisible({ timeout: 30_000 });
}

async function download(page: Page, name: string) {
    const [file] = await Promise.all([page.waitForEvent("download"), button(page, name).click()]);
    expect(file.suggestedFilename()).toMatch(/^review /);
    return readFile(await file.path(), "utf8");
}

test("TXT требует решения по всем заменам, исправленный текст и ключи восстанавливают оригинал", async ({
    page,
}) => {
    const input = "alpha@example.com, alpha@example.com\r\nКод A+B.\r\nТел. +7 900 123-45-67";
    await mask(page, input, true);
    await button(page, "Отмена").click();
    await expect(button(page, downloadResult)).toBeDisabled();
    await expect(button(page, downloadKeys)).toBeDisabled();
    await expect(page.getByRole("tab", { name: "Ключи демаскировки" })).toBeDisabled();
    await button(page, reviewName).click();
    const dialog = page.getByRole("region", { name: "Проверка замен" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("status")).toHaveText("Осталось проверить 3 из 3");
    await expect(button(page, "Подтвердить документ")).toBeDisabled();
    await expectNoWcagViolations(page, "TXT review");
    await button(page, "Принять").click();
    await expect(dialog.getByRole("status")).toHaveText("Осталось проверить 1 из 3");
    await switchMode(page, "Демаскировка");
    await expect(dialog).toHaveCount(0);
    await switchMode(page, "Маскировка");
    await expect(dialog.getByRole("status")).toHaveText("Осталось проверить 1 из 3");
    await button(page, "Отклонить").click();
    await dialog.getByRole("searchbox").fill("A+B");
    await button(page, "Найти в исходном тексте").click();
    await dialog.getByRole("combobox", { name: "Тип данных" }).selectOption("bank_details");
    await button(page, "Добавить маску").click();
    await expect(dialog.getByRole("status")).toHaveText("Осталось проверить 0 из 4");
    await button(page, "Подтвердить документ").click();
    await expect(dialog).toBeHidden();
    await expect(button(page, "Вернуться к рецензии")).toBeFocused();
    const text = await download(page, downloadResult);
    const keys = await download(page, downloadKeys);
    expect(text).toBe("[EMAIL_1], [EMAIL_1]\r\nКод [BANK_DETAILS_1].\r\nТел. +7 900 123-45-67");
    expect(keys).not.toContain("900");
    const restored = await page.request.post("/api/unmask", {
        headers: { Origin: new URL(page.url()).origin },
        data: { text, keys },
    });
    expect(restored.status()).toBe(200);
    expect((await restored.json()).text).toBe(input);
    await page.getByRole("textbox", { name: MASK_DATA }).fill("Новая версия");
    await expect(button(page, reviewName)).toHaveCount(0);
    await expect(button(page, downloadResult)).toBeDisabled();
    await expect(button(page, downloadKeys)).toBeDisabled();
});

test("проверка вставленного текста отменяется с клавиатуры, фильтр ограничивает массовое решение", async ({
    page,
}) => {
    await mask(page, "alpha@example.com, beta@example.com, тел. +7 900 123-45-67");
    await expect(button(page, downloadResult)).toBeEnabled();
    await expect(button(page, downloadKeys)).toBeEnabled();
    const result = page.getByRole("textbox", { name: "Результат" });
    const before = await result.inputValue();
    await button(page, reviewName).focus();
    await button(page, reviewName).press("Enter");
    await button(page, "Отклонить все (3)").click();
    await page.keyboard.press("Escape");
    await expect(button(page, reviewName)).toBeFocused();
    await expect(result).toHaveValue(before);
    await button(page, reviewName).click();
    await page.getByRole("searchbox").fill("Email");
    await button(page, "Отклонить найденные (2)").click();
    await expect(button(page, "Применить замены")).toBeDisabled();
    await page.getByRole("searchbox").clear();
    await button(page, "Принять все (1)").click();
    await button(page, "Применить замены").click();
    await expect(result).toHaveValue("alpha@example.com, beta@example.com, тел. [PHONE_1]");
    await button(page, reviewName).click();
    await button(page, "Сбросить правки").click();
    await button(page, "Принять все (3)").click();
    await button(page, "Применить замены").click();
    await expect(result).toHaveValue(before);
});

test("на узком экране можно разметить TXT вручную и вернуться к исходному тексту", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await mask(page, "ALPHA и пример.", true);
    const dialog = page.getByRole("region", { name: "Проверка замен" });
    await expect(button(page, "Оставить без замен")).toBeEnabled();
    await expectNoWcagViolations(page, "mobile TXT review without matches");
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    const source = dialog.getByRole("textbox", { name: "Исходный текст" });
    await source.click({ position: { x: 13, y: 14 } });
    for (let i = 0; i < 5; i++) await source.press("Shift+ArrowRight");
    await button(page, "Добавить маску").click();
    await button(page, "Показать в тексте").click();
    await button(page, "Добавить маску").click();
    await expect(dialog.getByRole("alert")).toContainText("без пересечений");
    await button(page, "Подтвердить документ").click();
    await expect(page.getByRole("textbox", { name: "Результат" })).toHaveValue(
        "[PERSON_1] и пример.",
    );
    await button(page, "Вернуться к рецензии").click();
    await button(page, "Сбросить правки").click();
    await button(page, "Оставить без замен").click();
    await expect(page.getByRole("textbox", { name: "Результат" })).toHaveValue(
        /Исходный текст не изменён/,
    );
    await expect(button(page, downloadResult)).toBeDisabled();
    await expect(button(page, downloadKeys)).toBeDisabled();
});
