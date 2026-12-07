import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

test.beforeEach(async ({ context, page }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires local test entry");
    const response = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    await page.goto("/");
    const guide = page.getByRole("button", { name: "Закрыть инструкцию" });
    if (await guide.count()) await guide.click();
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.setInputFiles('input[type="file"][accept*=".xlsx"]', {
        name: "money-synthetic.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await readFile(new URL("./fixtures/xlsx-money.xlsx", import.meta.url)),
    });
});

test("XLSX money: delayed analysis, exact navigation, independent decisions and export isolation", async ({
    page,
}, testInfo) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route(/\/api\/jobs\/[^/]+\/result/, async (route) => {
        const response = await route.fetch();
        await gate;
        await route.fulfill({ response });
    });
    const exportBodies: string[] = [];
    page.on("request", (request) => {
        if (request.url().includes("/api/apply-xlsx-review"))
            exportBodies.push(request.postData() ?? "");
    });
    try {
        await page.getByRole("button", { name: "Начать проверку предложений" }).click();
        await expect(
            page.getByRole("status").filter({ hasText: "Готовим анализ сумм…" }),
        ).toBeVisible();
        await expect(page.getByRole("button", { name: "Подтвердить", exact: true })).toBeDisabled();
        release();
        await page.getByRole("button", { name: "Поиск сумм", exact: true }).click();
        const first = page.getByLabel("Сумма Смета!B2", { exact: true });
        const duplicate = page.getByLabel("Сумма Повтор!A2", { exact: true });
        await expect(first).toContainText("Цена за единицу · Валюта: RUB");
        await expect(first).toContainText("Нормализованная сумма: 1250");
        await first.getByRole("button", { name: /Смета!B2/ }).click();
        await expect(page.locator(".xlsx-review__silurus-viewer")).toHaveAttribute(
            "aria-busy",
            "false",
        );
        await expect(
            page.locator(
                '.xlsx-review__highlights [data-review-cell="B2"][data-review-active="true"]',
            ),
        ).toHaveCount(1);
        await first.getByRole("button", { name: "Подтвердить", exact: true }).click();
        await expect(first).toContainText("Подтверждена");
        await expect(duplicate).toContainText("На проверке");
        await duplicate.getByRole("button", { name: "Отклонить", exact: true }).click();
        await expect(duplicate).toContainText("Отклонена");
        await expect(first).toContainText("Подтверждена");
        await expect(page.getByLabel("Сумма Смета!A7", { exact: true })).toContainText(
            "Проверьте масштаб",
        );
        await expect(page.getByLabel("Сумма Смета!A7", { exact: true })).toContainText(
            "Нормализованная сумма: не определена",
        );
        await expect(page.getByLabel("Рецензирование сумм Excel")).toContainText(
            "Расчётная ячейка",
        );
        await page.getByLabel("Рецензирование сумм Excel").evaluate((element) => {
            element.scrollTop = 0;
        });
        await page.screenshot({ path: testInfo.outputPath("money-review.png"), fullPage: true });
        await page.getByRole("tab", { name: "Тёмная", exact: true }).click();
        await page.screenshot({
            path: testInfo.outputPath("money-review-dark.png"),
            fullPage: true,
        });
        await page.getByRole("tab", { name: "Светлая", exact: true }).click();
        await page.getByRole("button", { name: "Маскировка данных" }).click();
        await page.getByRole("button", { name: "Принять все оставшиеся" }).click();
        await expect(page.getByRole("button", { name: /^Только XLSX/ })).toBeEnabled();
        expect(exportBodies.length).toBeGreaterThan(0);
        for (const body of exportBodies) expect(body).not.toContain('"id":"money:');
    } finally {
        release();
    }
});
