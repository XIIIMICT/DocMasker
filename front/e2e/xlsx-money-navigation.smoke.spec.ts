import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

for (const fixture of ["xlsx-money-simple-cycle.xlsx", "xlsx-money-summary.xlsx"]) {
    test(`money navigation and explicit bulk review: ${fixture}`, async ({
        context,
        page,
    }, info) => {
        test.setTimeout(180_000);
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
        await page.getByRole("tab", { name: /Excel/ }).click();
        await page.setInputFiles('input[type="file"][accept*=".xlsx"]', {
            name: fixture,
            mimeType: "application/octet-stream",
            buffer: await readFile(new URL(`./fixtures/${fixture}`, import.meta.url)),
        });
        await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
        await page.getByText("Суммы", { exact: true }).click();
        await page
            .getByRole("button", {
                name: "Начать анализ",
                exact: true,
            })
            .click();
        const cards = page.locator("[data-money-id]");
        await expect(cards.first()).toBeVisible({ timeout: 60000 });
        const details = page.getByLabel("Что будет замаскировано", { exact: true });
        await expect(details).toBeVisible();
        await expect(page.locator('[data-review-active="true"]')).toHaveCount(1);
        const firstText = await cards.first().getByRole("button").first().innerText();
        await cards.first().getByRole("button", { name: "Подтвердить", exact: true }).click();
        await expect(cards.first()).toContainText("Подтверждена");
        await expect(cards.nth(1)).toContainText("На проверке");
        await expect(details).not.toContainText(firstText.split(" · ")[0]!);
        await expect(page.locator('[data-review-active="true"]')).toHaveCount(1);
        if (fixture.includes("simple")) {
            const fragment = cards.filter({
                has: page.getByRole("button", { name: "Примеры!A6 · 250 руб.", exact: true }),
            });
            await fragment.getByRole("button").first().click();
            await expect(details).toContainText("только выделенный фрагмент");
            await expect(details.locator("mark")).toHaveText("250 руб.");
            await expect(details).toContainText("договор № 1250");
            await expect(
                page.locator('[data-review-cell="A6"][data-review-active="true"]'),
            ).toHaveCount(1);
            const duplicate = page.getByLabel("Сумма Повтор!A2", { exact: true });
            await duplicate.getByRole("button").first().click();
            await expect(details).toContainText("Повтор!A2");
            await expect(
                page.locator('[data-review-cell="A2"][data-review-active="true"]'),
            ).toHaveCount(1);
        }
        await cards.nth(1).getByRole("button", { name: "Отклонить", exact: true }).click();
        const rejectedId = await cards.nth(1).getAttribute("data-money-id");
        const bulk = page.getByRole("button", { name: /^Принять все оставшиеся суммы/ });
        await bulk.click();
        const dialog = page.getByRole("dialog", { name: "Принять оставшиеся суммы", exact: true });
        await expect(dialog).toBeVisible();
        expect(await dialog.locator("li").count()).toBe((await cards.count()) - 2);
        await dialog.getByRole("button", { name: "Отмена", exact: true }).click();
        await expect(cards.nth(2)).toContainText("На проверке");
        await bulk.click();
        await dialog
            .getByRole("button", { name: "Подтвердить перечисленные суммы", exact: true })
            .click();
        await expect(bulk).toBeDisabled();
        await expect(page.locator(`[data-money-id=${JSON.stringify(rejectedId)}]`)).toContainText(
            "Отклонена",
        );
        expect(await cards.filter({ hasText: "На проверке" }).count()).toBe(0);
        const plan = page.getByLabel("План экспорта сумм", { exact: true });
        await expect(plan).toContainText("План подготовлен", { timeout: 30000 });
        await plan.getByRole("button", { name: "Посмотреть изменения и предупреждения" }).click();
        const preflight = page.getByRole("dialog", { name: "Изменения расчётов и диаграмм" });
        const generate = preflight.getByRole("button", {
            name: "Подтвердить план и сформировать результат",
        });
        await expect(generate).toBeDisabled();
        await preflight
            .getByText("Проверил план изменений и возможные повторы", { exact: true })
            .click();
        await generate.click();
        await expect(page.getByRole("tab", { name: "Шаг 3", exact: true })).toHaveAttribute(
            "aria-selected",
            "true",
        );
        await expect(page.getByRole("button", { name: /^Только XLSX/ })).toBeEnabled({
            timeout: 30000,
        });
        await expect(page.getByRole("button", { name: /^Только ключи/ })).toBeEnabled();
        await expect(page.getByRole("button", { name: /XLSX.*ключи.*ZIP/ })).toBeEnabled();
        await expect(
            page.getByRole("button", { name: "Подготовить письмо", exact: true }),
        ).toBeEnabled();
        await page.screenshot({
            path: info.outputPath("money-navigation-bulk.png"),
            fullPage: true,
        });
    });
}
