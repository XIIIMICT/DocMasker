import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { LABEL_CATALOGUE } from "../src/shared/api/labels.generated";

const source =
    "Почта first@example.invalid. Повтор first@example.invalid. Оставить keep@example.invalid. Скрыть next@example.invalid.";
const masked = "Почта [EMAIL_1]. Повтор [EMAIL_1]. Оставить [EMAIL_2]. Скрыть [EMAIL_3].";
const emailTitle = LABEL_CATALOGUE.find((label) => label.id === "email")!.title;

for (const [profile, label] of [
    ["basic", "Базовый"],
    ["enhanced", "Повышенный"],
    ["strict", "Строгий"],
] as const) {
    test(`TXT uses the same explicit review in the ${profile} profile`, async ({ page }) => {
        test.skip(!process.env.AUTH_APP_ORIGIN, "Requires local temporary entry");
        await page.route("**/api/office/features", (route) =>
            route.fulfill({
                json: { confirmation: true, original_recovery: true, enhanced: true, strict: true },
            }),
        );
        let calls = 0;
        await page.route(/\/api\/(?:mask|office\/strict-text)$/, (route) => {
            calls++;
            const request = route.request();
            expect(new URL(request.url()).pathname).toBe(
                profile === "basic" ? "/api/mask" : "/api/office/strict-text",
            );
            if (profile === "basic") expect(request.postDataJSON()).toEqual({ text: source });
            else {
                expect(request.headers()["x-processing-profile"]).toBe(profile);
                expect(request.postData()).toBe(source);
            }
            return route.fulfill({
                json: {
                    text: masked,
                    keys: `${emailTitle}:\n  - first@example.invalid\n  - keep@example.invalid\n  - next@example.invalid\n`,
                    stats: {
                        total: 4,
                        occurrences_by_label: { email: 4 },
                        unique_by_label: { email: 3 },
                    },
                },
            });
        });
        await page.goto("/login");
        await page.addLocatorHandler(
            page.getByRole("button", { name: "Закрыть инструкцию" }),
            (button) => button.click(),
        );
        await page.getByRole("radiogroup").getByText(label, { exact: true }).click();
        await page.getByRole("button", { name: "Войти", exact: true }).click();
        await page.locator('input[accept*=".txt"]').setInputFiles({
            name: "synthetic.txt",
            mimeType: "text/plain",
            buffer: Buffer.from(source),
        });
        await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
        const review = page.getByRole("region", { name: "Рецензия TXT" });
        const confirm = page
            .locator("footer")
            .getByRole("button", { name: "Подтвердить документ", exact: true });
        await expect(confirm).toBeDisabled();
        await expect(
            page.getByRole("button", { name: "Скачать ZIP с паролем", exact: true }),
        ).toHaveCount(0);

        await review.getByRole("button", { name: "Принять", exact: true }).click();
        const stack = review.getByRole("button", { name: /Принятые предложения/ });
        await stack.click();
        await review
            .getByRole("button", { name: /first@example.invalid.*Принято вхождений: 2/ })
            .click();
        await review.getByRole("button", { name: "Изменить фрагмент", exact: true }).click();
        const editor = page.getByRole("dialog", { name: "Изменить фрагмент", exact: true });
        await editor.getByRole("button", { name: "+ слово слева", exact: true }).click();
        await editor.getByRole("button", { name: "Сохранить границы", exact: true }).click();
        await expect(editor).toHaveCount(0);
        await review.getByText("Предложения и сохранённые решения", { exact: true }).click();
        await review.getByRole("button", { name: /keep@example.invalid/ }).click();
        await review.getByRole("button", { name: "Отклонить", exact: true }).click();
        await review.getByRole("button", { name: "Принять всё (1)", exact: true }).click();
        await expect(
            page.getByText(
                "Все предложения проверены. Подтвердите документ, чтобы скачать результат.",
            ),
        ).toBeVisible();
        if (profile === "basic") await page.setViewportSize({ width: 390, height: 844 });
        await expect(confirm).toBeInViewport();
        await confirm.click();
        const expected =
            "[EMAIL_1]. Повтор [EMAIL_2]. Оставить keep@example.invalid. Скрыть [EMAIL_3].";
        await expect(page.getByRole("textbox", { name: "Результат", exact: true })).toHaveValue(
            expected,
        );
        await expect(
            page.getByRole("button", { name: "Скачать ZIP с паролем", exact: true }),
        ).toBeInViewport();
        const event = page.waitForEvent("download");
        await page
            .getByRole("button", { name: "Скачать замаскированный файл", exact: true })
            .click();
        expect(await readFile(await (await event).path(), "utf8")).toBe(expected);
        await page.getByRole("button", { name: "Вернуться к рецензии", exact: true }).click();
        await expect(review).toBeVisible();
        await expect(
            page.getByRole("button", { name: "Скачать замаскированный файл", exact: true }),
        ).toHaveCount(0);
        expect(calls).toBe(1);
    });
}
