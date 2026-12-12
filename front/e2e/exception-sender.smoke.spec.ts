import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

test.beforeEach(async ({ context, page }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires local test entry");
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
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "synthetic.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: await readFile(new URL("./fixtures/review-attributes.docx", import.meta.url)),
    });
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await expect(page.getByRole("tab", { name: "Ключи демаскировки", exact: true })).toBeEnabled();
    await page.locator(".review-card--organization .review-card__select").click();
    await page.getByRole("button", { name: "Предложить в словарь", exact: true }).click();
});

for (const success of [true, false])
    test(`sender form validates contacts and reports ${success ? "mocked delivery" : "delivery failure"}`, async ({
        page,
    }) => {
        const dialog = page.getByRole("dialog", { name: "Предложить правило администратору" });
        await dialog.getByRole("button", { name: "Правило для словаря" }).click();
        await page.getByRole("menuitemradio", { name: "Всегда маскировать", exact: true }).click();
        await dialog
            .getByLabel("Причина", { exact: true })
            .fill("Синтетическое правило для проверки формы");
        await dialog.getByText("Я согласен отправить мои ФИО и email", { exact: false }).click();
        await expect(dialog.getByRole("checkbox")).toBeChecked();
        const send = dialog.getByRole("button", { name: "Отправить администратору", exact: true });
        await expect(send).toBeDisabled();
        await dialog.getByLabel("ФИО сотрудника", { exact: true }).fill("Иванов Иван Иванович");
        await dialog.getByLabel("Email", { exact: true }).fill("broken");
        await expect(send).toBeDisabled();
        await dialog.getByLabel("Email", { exact: true }).fill("employee@example.test");
        let body: Record<string, unknown> = {};
        await page.route("**/api/exceptions/proposals", async (route) => {
            body = route.request().postDataJSON();
            await route.fulfill({
                status: success ? 200 : 503,
                json: success
                    ? { ok: true, telegram_sent: true, email_sent: true }
                    : { error: "Не удалось передать запрос администратору." },
            });
        });
        await send.click();
        if (success)
            await expect(
                page
                    .getByRole("status")
                    .filter({ hasText: "Запрос передан администратору в Telegram и по почте." }),
            ).toBeVisible();
        else
            await expect(dialog.getByRole("alert")).toHaveText(
                "Не удалось передать запрос администратору.",
            );
        expect(body.sender_name).toBe("Иванов Иван Иванович");
        expect(body.sender_email).toBe("employee@example.test");
        expect(Object.keys(body).sort()).toEqual([
            "label",
            "policy",
            "reason",
            "sender_email",
            "sender_name",
            "value",
        ]);
    });
