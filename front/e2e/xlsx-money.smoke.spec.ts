import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

test.beforeEach(async ({ context, page }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires local test entry");
    const response = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    await page.addLocatorHandler(
        page.getByRole("button", { name: "Закрыть инструкцию" }),
        async () => {
            await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        },
    );
    await page.goto("/");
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
        await page.getByText("Суммы", { exact: true }).click();
        await page
            .getByRole("button", {
                name: "Начать анализ",
                exact: true,
            })
            .click();
        await expect(
            page.getByRole("status").filter({ hasText: "Готовим анализ сумм…" }),
        ).toBeVisible();
        await expect(page.getByRole("button", { name: "Подтвердить", exact: true })).toBeDisabled();
        release();
        await page.getByRole("button", { name: "Поиск сумм", exact: true }).click();
        const moneyLabel = page
            .getByRole("button", { name: "Поиск сумм", exact: true })
            .locator("span");
        const dataLabel = page
            .getByRole("button", { name: "Маскировка данных", exact: true })
            .locator("span");
        const animation = (node: Element) => getComputedStyle(node).animationName;
        await expect(moneyLabel).toHaveCSS("animation-name", "xlsx-active-section-pulse");
        expect(await dataLabel.evaluate(animation)).toBe("none");
        const pulse = await moneyLabel.evaluate((node) => {
            const effect = node.getAnimations()[0];
            effect.pause();
            effect.currentTime = 0;
            const first = Number(getComputedStyle(node).opacity);
            effect.currentTime = 900;
            const middle = Number(getComputedStyle(node).opacity);
            effect.play();
            return { first, middle };
        });
        expect(pulse.first).toBe(1);
        expect(pulse.middle).toBeCloseTo(0.7);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await expect(moneyLabel).toHaveCSS("animation-name", "none");
        await expect(moneyLabel).toHaveCSS("opacity", "1");
        await page.emulateMedia({ reducedMotion: "no-preference" });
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
        await expect(moneyLabel).toHaveCSS("animation-name", "xlsx-active-section-pulse");
        await expect(dataLabel).toHaveCSS("animation-name", "none");
        await page.screenshot({
            path: testInfo.outputPath("money-review-dark.png"),
            fullPage: true,
        });
        await page.getByRole("tab", { name: "Светлая", exact: true }).click();
        // This fixture intentionally contains unsupported monetary dependencies.
        // Reject money to verify that the legacy non-money exporter is unchanged.
        const cards = page.locator("[data-money-id]");
        for (const card of await cards.all())
            await card.getByRole("button", { name: "Отклонить", exact: true }).click();
        await page.getByRole("button", { name: "Маскировка данных" }).click();
        await expect(dataLabel).toHaveCSS("animation-name", "xlsx-active-section-pulse");
        await expect(moneyLabel).toHaveCSS("animation-name", "none");
        await page.getByRole("button", { name: "Принять все оставшиеся" }).click();
        await expect(page.getByRole("button", { name: /^Только XLSX/ })).toBeEnabled();
        expect(exportBodies.length).toBeGreaterThan(0);
        for (const body of exportBodies) {
            const legacy = body.match(/name="decisions"\r?\n\r?\n([^\r\n]*)/)?.[1];
            expect(legacy).toBeDefined();
            expect(legacy).not.toContain('"id":"money:');
        }
    } finally {
        release();
    }
});

test("XLSX money decisions are cleared by opt-out, reanalysis and a new source", async ({
    page,
}) => {
    await page.getByText("Суммы", { exact: true }).click();
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await page.getByRole("button", { name: "Поиск сумм", exact: true }).click();
    const first = page.getByLabel("Сумма Смета!B2", { exact: true });
    await first.getByRole("button", { name: "Подтвердить", exact: true }).click();
    await expect(first).toContainText("Подтверждена");
    await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
    await page.getByText("Суммы", { exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).not.toBeChecked();
    const result = page.waitForRequest((request) => request.url().endsWith("/api/review-xlsx"));
    await page
        .getByRole("button", {
            name: "Повторить анализ",
            exact: true,
        })
        .click();
    expect((await result).postData()).toMatch(/name="include_amounts"\r?\n\r?\nfalse/);
    await expect(page.getByRole("button", { name: "Принять все оставшиеся" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Поиск сумм", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
    await page.getByText("Суммы", { exact: true }).click();
    await page
        .getByRole("button", {
            name: "Повторить анализ",
            exact: true,
        })
        .click();
    await page.getByRole("button", { name: "Поиск сумм", exact: true }).click();
    await expect(first).toContainText("На проверке");
    await page.getByRole("button", { name: "Выбрать другой файл", exact: true }).click();
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.setInputFiles('input[type="file"][accept*=".xlsx"]', {
        name: "new-synthetic.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await readFile(new URL("./fixtures/xlsx-money-simple-cycle.xlsx", import.meta.url)),
    });
    await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).not.toBeChecked();
    await expect(page.locator("[data-money-id]")).toHaveCount(0);
});
