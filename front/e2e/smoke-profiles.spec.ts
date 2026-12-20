import { readFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";

import { MASK_DATA, SAMPLE_DOCX } from "./_helpers";
import { expectNoWcagViolations } from "./helpers/a11y";
import { DATA_FILE_INPUT } from "./helpers/selectors";

function button(page: Page, name: string) {
    return page.getByRole("button", { name, exact: true });
}

const configure = "Настроить профиль маскировки";
const title = "Профиль маскировки";
const example = "ООО «Ромашка». Итого 150 000 руб. mail@example.org";

test("три профиля меняют категории на одном тексте, отмена сохраняет результат", async ({
    page,
}) => {
    await page.goto("/");
    const summary = page.locator(".mask-profile-summary");
    await expect(summary).toContainText("Передача в нейросеть");
    await expect(summary).toContainText("9 из 10");
    await page.getByRole("textbox", { name: MASK_DATA }).fill(example);
    await button(page, "Замаскировать").click();
    const result = page.getByRole("textbox", { name: "Результат" });
    await expect(result).toHaveValue(/\[ORGANIZATION_1\].*150 000 руб.*\[EMAIL_1\]/, {
        timeout: 30000,
    });

    await button(page, configure).click();
    await expect(page.getByRole("heading", { name: title })).toBeFocused();
    await expect(page.getByRole("checkbox", { name: "Суммы" })).not.toBeChecked();
    await page.getByRole("button", { name: /Публичное размещение/ }).click();
    await expect(page.getByRole("checkbox", { name: "Суммы" })).toBeChecked();
    await expectNoWcagViolations(page, title);
    await page.keyboard.press("Escape");
    await expect(button(page, configure)).toBeFocused();
    await expect(summary).toContainText("9 из 10");
    await expect(result).toHaveValue(/150 000 руб/);

    await button(page, configure).click();
    await page.getByRole("button", { name: /Передача третьим лицам/ }).click();
    await expect(page.getByRole("checkbox", { name: "Организации" })).not.toBeChecked();
    await button(page, "Повторить анализ").click();
    await expect(result).toHaveValue(/Ромашка.*150 000 руб.*\[EMAIL_1\]/);
    await expect(summary).toContainText("8 из 10");

    await button(page, configure).click();
    await page.getByRole("button", { name: /Публичное размещение/ }).click();
    await button(page, "Повторить анализ").click();
    await expect(result).toHaveValue(/\[ORGANIZATION_1\].*\[AMOUNT_1\].*\[EMAIL_1\]/);
    await expect(summary).toContainText("10 из 10");
});

test("свой профиль сохраняется без документа, TXT попадает на рецензию с выбранным типом", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await button(page, configure).click();
    await button(page, "Снять выбор").click();
    await expect(button(page, "Применить профиль")).toBeDisabled();
    await page.getByText("Email", { exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "Email" })).toBeChecked();
    await button(page, "Сохранить как новый профиль").click();
    await page.getByRole("textbox", { name: "Название профиля" }).fill("Только почта");
    await button(page, "Сохранить профиль").click();
    await button(page, "Применить профиль").click();
    await expect(page.locator(".mask-profile-summary")).toContainText("Только почта");
    await page.reload();
    await expect(page.locator(".mask-profile-summary")).toContainText("Только почта");
    await page.setInputFiles(DATA_FILE_INPUT, {
        name: "profile.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(example),
    });
    await expect(page.getByRole("textbox", { name: MASK_DATA })).toHaveValue(example);
    const sent = page.waitForRequest((req) => req.url().endsWith("/api/mask"));
    await button(page, "Начать анализ").click();
    const data = (await sent).postDataJSON();
    expect(data.profile_snapshot.attribute_ids).toEqual(["email"]);
    expect(data.profile_snapshot.format).toBe("text");
    expect(JSON.stringify(data.profile_snapshot)).not.toContain("Только почта");
    await expect(page.getByRole("region", { name: "Проверка замен" })).toBeVisible();
    await button(page, "Отмена").click();
    await expect(page.getByRole("textbox", { name: "Результат" })).toHaveValue(
        /Ромашка.*150 000 руб.*\[EMAIL_1\]/,
    );
});

test("при переходе с текста на DOCX выбор сохраняется и проверяется для Word", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await button(page, configure).click();
    await button(page, "Снять выбор").click();
    const phone = page.getByRole("checkbox", { name: "Номера телефонов" });
    await phone.press("Space");
    await expect(phone).toBeChecked();
    await button(page, "Применить профиль").click();
    await expect(page.locator(".mask-profile-summary")).toContainText("Изменено вручную");
    await page.setInputFiles(DATA_FILE_INPUT, SAMPLE_DOCX);
    await expect(button(page, "Удалить файл")).toBeVisible();
    await button(page, "Замаскировать").click();
    const review = page.getByRole("region", { name: "Проверка документа" });
    const accept = review.getByRole("button", { name: "Принять показанные" });
    await expect(accept).toBeEnabled({ timeout: 60_000 });
    await expect(review).toContainText("Номера телефонов");
    await expect(review).not.toContainText("Физлица");
    await accept.click();
    const confirm = review.getByRole("button", { name: "Подтвердить и подготовить документ" });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    const download = review.getByRole("button", { name: "Скачать документ" });
    await expect(download).toBeVisible({ timeout: 60_000 });
    const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
    const archive = await JSZip.loadAsync(await readFile(await file.path()));
    const xml = await archive.file("word/document.xml")?.async("string");
    expect(xml).toContain("[PHONE_1]");
    expect(xml).not.toContain("[PERSON_1]");
});

test("фоновый TXT после перезагрузки восстанавливает состав профиля из результата", async ({
    page,
}) => {
    // Hold only the first page's poll. The API, worker, archive and resumed polling are real.
    let paused = true;
    await page.route("**/api/jobs/*", async (route) => {
        if (!paused || route.request().method() !== "GET") return route.continue();
        const jobId = new URL(route.request().url()).pathname.split("/").pop();
        await route.fulfill({
            json: {
                job_id: jobId,
                status: "running",
                phase: "detection",
                progress: 30,
                attempt: 1,
                error_code: null,
                result_url: null,
            },
        });
    });
    await page.goto("/");
    const input = example + "\n" + "abc ".repeat(5100) + crypto.randomUUID();
    await page.setInputFiles(DATA_FILE_INPUT, {
        name: "background.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(input),
    });
    await expect(button(page, "Начать анализ")).toBeEnabled();
    await button(page, configure).click();
    await button(page, "Снять выбор").click();
    await page.getByText("Email", { exact: true }).click();
    const submitted = page.waitForResponse((response) => response.url().endsWith("/api/mask"));
    await button(page, "Начать анализ").click();
    expect((await submitted).status()).toBe(202);
    await expect(button(page, "Отменить операцию")).toBeVisible();
    const stored = await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem("docmasker.activeJob") ?? "{}"),
    );
    expect(Object.keys(stored).sort()).toEqual(["accepted", "mode", "reviewTxt"]);
    await page.reload();
    await expect(button(page, "Отменить операцию")).toBeVisible();
    paused = false;
    await expect(page.getByRole("region", { name: "Проверка замен" })).toBeVisible({
        timeout: 20000,
    });
    await button(page, "Отмена").click();
    await expect(page.locator(".mask-profile-summary")).toContainText("1 из 10");
    await expect(page.locator(".mask-profile-summary")).toContainText("Изменено вручную");
    await expect(page.getByRole("textbox", { name: "Результат" })).toHaveValue(
        /Ромашка.*150 000 руб.*\[EMAIL_1\]/,
    );
    await button(page, configure).click();
    await expect(page.getByRole("checkbox", { name: "Email" })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Организации" })).not.toBeChecked();
});
