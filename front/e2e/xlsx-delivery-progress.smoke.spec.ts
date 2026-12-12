import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

test("Excel money is opt-in and delivery shows progress until the result is ready", async ({
    context,
    page,
}) => {
    await page.addLocatorHandler(
        page.getByRole("button", { name: "Закрыть инструкцию" }),
        async () => {
            await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        },
    );
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires test entry");
    const response = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    await page.goto("/");
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.setInputFiles('input[type="file"][accept*=".xlsx"]', {
        name: "delivery-synthetic.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await readFile(new URL("./fixtures/xlsx-money.xlsx", import.meta.url)),
    });
    await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).not.toBeChecked();
    const analysis = page.waitForRequest((request) => request.url().endsWith("/api/review-xlsx"));
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    const payload = (await analysis).postData()!;
    expect(payload).toMatch(/name="include_amounts"\r?\n\r?\nfalse/);
    await expect(page.getByRole("button", { name: "Принять все оставшиеся" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Поиск сумм", exact: true })).toHaveCount(0);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route("**/api/apply-xlsx-review", async (route) => {
        const result = await route.fetch();
        await gate;
        await route.fulfill({ response: result });
    });
    try {
        await page.getByRole("button", { name: "Принять все оставшиеся" }).click();
        const progress = page.getByRole("progressbar", {
            name: "Формируем результат…",
            exact: true,
        });
        await expect(progress).toBeVisible();
        await expect(progress).not.toHaveAttribute("aria-valuenow");
        await expect(page.getByRole("button", { name: /^Только XLSX/ })).toBeDisabled();
        await page.screenshot({ path: "test-results/xlsx-delivery-progress.png", fullPage: true });
        release();
        await expect(page.getByRole("button", { name: /^Только XLSX/ })).toBeEnabled();
        await expect(progress).toHaveCount(0);
    } finally {
        release();
    }
});
