import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

for (const appearance of ["default", "corporate", "secret"])
    for (const theme of ["light", "dark"])
        test(`security help is complete, accessible and preserves the draft in ${appearance} ${theme}`, async ({
            context,
            page,
        }, info) => {
            expect(
                (
                    await context.request.post("/api/auth/temporary", {
                        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                        maxRedirects: 0,
                    })
                ).status(),
            ).toBe(303);
            await page.addInitScript(
                ({ appearance, theme }) => {
                    localStorage.setItem("theme", theme);
                    localStorage.setItem(
                        "kashtanka.palette",
                        appearance === "default" ? "default" : "corporate",
                    );
                    localStorage.setItem(
                        "kashtanka.secret-presentation",
                        appearance === "secret" ? "on" : "off",
                    );
                },
                { appearance, theme },
            );
            await page.goto("/");
            await expect(page.locator("html")).toHaveClass(new RegExp(theme));
            await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
            const source = page.getByRole("textbox", {
                name: "Данные для маскировки",
                exact: true,
            });
            await source.fill("Учебный черновик остаётся после чтения ИБ");
            const opener = page.getByRole("button", { name: "Инструкция", exact: true });
            await opener.click();
            const dialog = page.getByRole("dialog");
            await dialog.getByRole("button", { name: "Что нового", exact: true }).click();
            const tab = dialog.getByRole("tab", { name: "ИБ", exact: true });
            await tab.click();
            await expect(tab).toHaveAttribute("aria-selected", "true");
            const article = dialog.getByRole("article", { name: "Информационная безопасность" });
            const logo = article.getByRole("img", { name: "Росхим — информационная безопасность" });
            await expect(logo).toBeVisible();
            await expect(logo).toHaveAttribute(
                "src",
                appearance === "secret" ? "/roschim-security-secret.png" : "/roschim-security.png",
            );
            await expect
                .poll(() =>
                    logo.evaluate(
                        (el: HTMLImageElement) => el.complete && el.naturalWidth === 1254,
                    ),
                )
                .toBe(true);
            await expect(article).toContainText(
                "Парольная защита скачивания применяется в браузере",
            );
            await expect(article).toContainText("2 часа с момента загрузки.");
            await expect(article).toContainText("Контрольное чтение постороннего файла");
            await expect(article.getByRole("heading")).toHaveCount(12);
            for (const width of [1440, 390]) {
                await page.setViewportSize({ width, height: 900 });
                await article.getByRole("heading").first().scrollIntoViewIfNeeded();
                await expect(tab).toBeVisible();
                const tabBox = (await tab.boundingBox())!;
                const listBox = (await dialog.getByRole("tablist").boundingBox())!;
                expect(tabBox.x).toBeGreaterThanOrEqual(listBox.x);
                expect(tabBox.x + tabBox.width).toBeLessThanOrEqual(listBox.x + listBox.width + 1);
                await expect
                    .poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
                    .toBeLessThanOrEqual(1);
                await page.screenshot({
                    path: info.outputPath(`security-${width}.png`),
                    animations: "disabled",
                });
                await article
                    .getByRole("heading", { name: "Что остаётся согласовать и усилить" })
                    .scrollIntoViewIfNeeded();
                await expect(
                    dialog.getByRole("button", { name: "Закрыть", exact: true }),
                ).toBeVisible();
            }
            await tab.focus();
            await page.keyboard.press("ArrowLeft");
            await expect(
                dialog.getByRole("tab", { name: "История релизов", exact: true }),
            ).toBeFocused();
            await page.keyboard.press("ArrowRight");
            await expect(tab).toBeFocused();
            await dialog.getByRole("button", { name: "Назад к инструкции", exact: true }).click();
            await expect(
                dialog.getByRole("button", { name: "Что нового", exact: true }),
            ).toBeFocused();
            await page.keyboard.press("Escape");
            await expect(dialog).toBeHidden();
            await expect(opener).toBeFocused();
            await expect(source).toHaveValue("Учебный черновик остаётся после чтения ИБ");
        });

test("corporate connection and security backlog open inside the help dialog", async ({
    context,
    page,
    baseURL,
}, testInfo) => {
    const response = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN ?? baseURL! },
        maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    const draft = page.getByRole("textbox", { name: "Данные для маскировки", exact: true });
    await draft.fill("Учебный черновик.");
    await page.getByRole("button", { name: "Инструкция", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Что нового", exact: true }).click();
    await dialog.getByRole("tab", { name: "ИБ", exact: true }).click();
    const inventory = dialog.getByRole("article", { name: "Информационная безопасность" });
    await expect(inventory.getByText("Новое", { exact: true })).toHaveCount(5);

    const corporateTrigger = dialog.getByRole("button", { name: "Корпоративное подключение" });
    await corporateTrigger.click();
    const corporate = dialog.getByRole("article", { name: "Корпоративное подключение" });
    await expect(
        corporate.getByRole("heading", { name: "Корпоративное подключение" }),
    ).toBeFocused();
    await expect(corporate).toContainText("Как разграничивать пользователей и документы");
    const download = page.waitForEvent("download");
    await corporate.getByRole("button", { name: "Скачать инструкцию" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toContain("корпоративное подключение.md");
    const markdown = await readFile((await file.path())!, "utf8");
    expect(markdown).toContain("## Что требуется от инфраструктуры");
    expect(markdown).toContain("## Данные, резервные копии и приёмка");
    await page.screenshot({ path: testInfo.outputPath("corporate-connection.png") });

    await corporate.getByRole("button", { name: "Назад к мерам ИБ" }).click();
    await expect(corporateTrigger).toBeFocused();
    await dialog.getByRole("button", { name: "Бэклог ИБ", exact: true }).click();
    const backlog = dialog.getByRole("article", { name: "Бэклог ИБ" });
    await expect(
        backlog.getByRole("heading", { name: "Серверная политика профилей ИБ" }),
    ).toBeVisible();
    await expect(backlog.getByText("На согласовании", { exact: true }).first()).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const database = backlog.locator('[aria-labelledby="backlog-postgres-runtime"]');
    await expect(database.getByText("Проверено локально", { exact: true })).toBeVisible();
    await expect(database.getByText("Требование ИБ", { exact: true })).toBeVisible();
    await database.getByText("История изменений", { exact: true }).click();
    const latestChange = database
        .getByRole("listitem")
        .filter({ hasText: "с ограниченной рабочей ролью" });
    await expect(latestChange.getByText("Что сделано", { exact: true })).toBeVisible();
    await expect(latestChange.getByText("Что подтверждено", { exact: true })).toBeVisible();
    await expect(latestChange).toContainText("Целевое подключение остаётся прежним.");
    await expect(latestChange.locator("time")).toHaveAttribute("datetime", "2026-12-14");
    await expect
        .poll(() => dialog.evaluate((e) => e.scrollWidth - e.clientWidth))
        .toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath("security-backlog-mobile.png") });

    await dialog.getByRole("button", { name: "Назад к инструкции", exact: true }).click();
    await dialog.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await expect(draft).toHaveValue("Учебный черновик.");
});
