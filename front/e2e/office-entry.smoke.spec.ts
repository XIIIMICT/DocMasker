import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

test.beforeEach(async ({ context, page }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires isolated local entry");
    const entered = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(entered.status()).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
});

test("shared Office entry preserves text drafts across PDF and modes, including keyboard and narrow themes", async ({
    page,
}, info) => {
    await page
        .getByRole("textbox", { name: "Данные для маскировки", exact: true })
        .fill("Учебный черновик маскировки");
    const office = page.getByRole("tab", { name: /Word \/ Excel/ });
    await expect(page.locator('input[type=file][accept*=".docx"]')).toHaveAttribute(
        "accept",
        /\.xlsx/,
    );
    await office.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: /PDF · скан/ })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await page.getByRole("tab", { name: /PDF · скан/ }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(office).toHaveAttribute("aria-selected", "true");
    await expect(
        page.getByRole("textbox", { name: "Данные для маскировки", exact: true }),
    ).toHaveValue("Учебный черновик маскировки");
    await page.getByRole("tab", { name: /PDF · скан/ }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "synthetic.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-1.7\nSynthetic source, no analysis requested\n%%EOF"),
    });
    await page.getByRole("button", { name: "Назад к документу", exact: true }).click();
    await page.getByRole("button", { name: "Выбрать другой файл", exact: true }).click();
    await office.click();
    await expect(
        page.getByRole("textbox", { name: "Данные для маскировки", exact: true }),
    ).toHaveValue("Учебный черновик маскировки");
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
    const data = page.getByRole("textbox", { name: "Данные для демаскировки", exact: true });
    await data.fill("Учебный черновик восстановления");
    await page.getByRole("button", { name: /Режим: Демаскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Маскировка", exact: true }).click();
    await expect(
        page.getByRole("textbox", { name: "Данные для маскировки", exact: true }),
    ).toHaveValue("Учебный черновик маскировки");
    await page.setInputFiles('input[type=file][accept*=".docx"]', {
        name: "unsupported.xlsm",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("synthetic"),
    });
    await expect(page.getByRole("textbox", { name: "Ошибка", exact: true })).toHaveValue(
        "Ошибка: Поддерживаются файлы Word (.docx), Excel (.xlsx) и .txt.",
    );
    await expect(
        page.getByRole("textbox", { name: "Данные для маскировки", exact: true }),
    ).toHaveValue("Учебный черновик маскировки");
    for (const theme of ["Светлая", "Тёмная"]) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole("tab", { name: theme, exact: true }).click();
        for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: 900 });
            await expect(office).toBeVisible();
            await expect
                .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
                .toBe(true);
            await page.screenshot({
                path: info.outputPath(`entry-${theme}-${width}.png`),
                fullPage: true,
            });
        }
    }
});

for (const kind of ["docx", "xlsx"] as const) {
    for (const method of ["picker", "drop"] as const) {
        test(`${kind} automatically enters existing review through shared ${method}`, async ({
            page,
        }, info) => {
            const buffer = await readFile(
                new URL(`./fixtures/review-attributes.${kind}`, import.meta.url),
            );
            if (method === "picker") {
                await page.setInputFiles('input[type=file][accept*=".docx"]', {
                    name: `synthetic.${kind}`,
                    mimeType: "application/octet-stream",
                    buffer,
                });
            } else {
                const transfer = await page.evaluateHandle(
                    ({ bytes, kind }) => {
                        const transfer = new DataTransfer();
                        transfer.items.add(
                            new File([Uint8Array.from(bytes)], `synthetic.${kind}`, {
                                type: "application/octet-stream",
                            }),
                        );
                        return transfer;
                    },
                    { bytes: [...buffer], kind },
                );
                await page
                    .locator(".editor-pane")
                    .first()
                    .dispatchEvent("drop", { dataTransfer: transfer });
            }
            await expect(
                page.getByRole("heading", { name: "Профиль маскирования", exact: true }),
            ).toBeVisible();
            await expect(page.locator(".app-header__review-file")).toContainText(
                `synthetic.${kind}`,
            );
            await expect(
                page.getByRole("checkbox", { name: "Суммы", exact: true }),
            ).not.toBeChecked();
            await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
            await expect(page.getByRole("tab", { name: "Шаг 2", exact: true })).toHaveAttribute(
                "aria-selected",
                "true",
                { timeout: 60000 },
            );
            await expect(
                page
                    .locator(kind === "docx" ? ".docx-viewer" : ".xlsx-review__silurus-viewer")
                    .first(),
            ).toBeVisible({ timeout: 60000 });
            await page.screenshot({
                path: info.outputPath(`${kind}-${method}-review.png`),
                fullPage: true,
            });
            if (method === "picker") {
                for (const theme of ["Светлая", "Тёмная"]) {
                    await page.setViewportSize({ width: 1440, height: 900 });
                    await page.getByRole("tab", { name: theme, exact: true }).click();
                    for (const width of [1440, 390]) {
                        await page.setViewportSize({ width, height: 900 });
                        await page.screenshot({
                            path: info.outputPath(`${kind}-review-${theme}-${width}.png`),
                            fullPage: true,
                        });
                    }
                }
                await page.setViewportSize({ width: 1440, height: 900 });
            }
            await page.getByRole("button", { name: "Выбрать другой файл", exact: true }).click();
            await expect(page.getByRole("tab", { name: /Word \/ Excel/ })).toBeVisible();
            await expect(page.getByRole("tab", { name: /PDF · скан/ })).toBeVisible();
        });
    }
}

test("Excel amount opt-in stays independent and a new Office source carries no decisions", async ({
    page,
}) => {
    await page.setInputFiles('input[type=file][accept*=".docx"]', {
        name: "synthetic-money.xlsx",
        mimeType: "application/octet-stream",
        buffer: await readFile(new URL("./fixtures/xlsx-money.xlsx", import.meta.url)),
    });
    const amounts = page.getByRole("checkbox", { name: "Суммы", exact: true });
    await expect(amounts).not.toBeChecked();
    await page.getByText("Суммы", { exact: true }).click();
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    await page.getByRole("button", { name: "Поиск сумм", exact: true }).click();
    const first = page.getByLabel("Сумма Смета!B2", { exact: true });
    const duplicate = page.getByLabel("Сумма Повтор!A2", { exact: true });
    await first.getByRole("button", { name: "Подтвердить", exact: true }).click();
    await expect(first).toContainText("Подтверждена");
    await expect(duplicate).toContainText("На проверке");
    await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
    await page.getByText("Суммы", { exact: true }).click();
    await expect(amounts).not.toBeChecked();
    const analysis = page.waitForRequest((request) => request.url().endsWith("/api/review-xlsx"));
    await page.getByRole("button", { name: "Повторить анализ", exact: true }).click();
    expect((await analysis).postData()).toMatch(/name="include_amounts"\r?\n\r?\nfalse/);
    await expect(page.getByRole("tab", { name: "Шаг 2", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.getByRole("button", { name: "Поиск сумм", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Выбрать другой файл", exact: true }).click();
    await page.setInputFiles('input[type=file][accept*=".docx"]', {
        name: "replacement.docx",
        mimeType: "application/octet-stream",
        buffer: await readFile(new URL("./fixtures/review-attributes.docx", import.meta.url)),
    });
    await expect(
        page.getByRole("heading", { name: "Профиль маскирования", exact: true }),
    ).toBeVisible();
    await expect(amounts).not.toBeChecked();
    await expect(page.locator("[data-money-id]")).toHaveCount(0);
});
