import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
const TITLE = "Каштанка: от документа к безопасной копии";

test.beforeEach(async ({ context }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires local test entry");
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(303);
});

for (const kind of ["docx", "xlsx"] as const)
    test(`${kind}: instruction and both help tabs preserve unfinished review and preview keys`, async ({
        page,
    }, testInfo) => {
        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
        await page.setInputFiles(`input[type="file"][accept*=".${kind}"]`, {
            name: `synthetic.${kind}`,
            mimeType: "application/octet-stream",
            buffer: await readFile(
                new URL(`./fixtures/review-attributes.${kind}`, import.meta.url),
            ),
        });
        await page
            .getByRole("button", {
                name: "Начать анализ",
                exact: true,
            })
            .click();
        const active = page.locator(
            kind === "docx" ? ".review-card.is-selected" : ".xlsx-review__proposal.is-selected",
        );
        const accept = active.getByRole("button", { name: "Принять", exact: true });
        await expect(accept).toBeEnabled();
        await accept.click();
        await expect(page.getByRole("button", { name: /Принятые предложения/ })).toContainText("1");
        const pending =
            kind === "docx"
                ? await page.locator(".review-card--pending").count()
                : await page.locator(".xlsx-review__proposal").count();
        expect(pending).toBeGreaterThan(0);
        // A decision invalidates Word's provisional output; use the existing
        // result preparation action before inspecting its current key preview.
        if (kind === "docx")
            await page.getByRole("tab", { name: "Итоговый DOCX", exact: true }).click();
        const keysTab = page.getByRole("tab", { name: "Ключи демаскировки", exact: true });
        await expect(keysTab).toBeEnabled();
        await keysTab.click();
        const keys = page.locator('pre[aria-label="Ключи демаскировки YAML"]');
        await expect(keys).not.toBeEmpty();
        const before = await keys.innerText();
        const opener = page.getByRole("button", { name: "Инструкция", exact: true });
        await opener.click();
        const dialog = page.getByRole("dialog", { name: TITLE });
        await dialog.getByRole("button", { name: "Что нового", exact: true }).click();
        const history = dialog.getByRole("tab", { name: "История релизов", exact: true });
        await expect(history).toHaveAttribute("aria-selected", "true");
        await expect(history).toBeFocused();
        await expect(page.getByRole("dialog")).toHaveCount(1);
        await expect(dialog.getByLabel("Черновик изменений")).toHaveCount(0);
        await expect(dialog.getByLabel("Опубликованные релизы", { exact: true })).toBeVisible();
        await page.screenshot({
            path: testInfo.outputPath(`${kind}-history.png`),
            animations: "disabled",
        });
        await page.keyboard.press("ArrowLeft");
        const capabilities = dialog.getByRole("tab", { name: "Что умеет Каштанка", exact: true });
        await expect(capabilities).toHaveAttribute("aria-selected", "true");
        await expect(
            dialog.getByRole("grid", { name: "Форматы и режимы", exact: true }),
        ).toBeVisible();
        await page.screenshot({
            path: testInfo.outputPath(`${kind}-capabilities.png`),
            animations: "disabled",
        });
        await dialog.getByRole("button", { name: "Назад к инструкции", exact: true }).click();
        await expect(dialog.getByRole("button", { name: "Что нового", exact: true })).toBeFocused();
        await expect(dialog).toContainText("1. Загрузите");
        await dialog.getByRole("button", { name: "Что нового", exact: true }).click();
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(opener).toBeFocused();
        await expect(keysTab).toHaveAttribute("aria-selected", "true");
        expect(await keys.innerText()).toBe(before);
        await expect(page.getByRole("tab", { name: "Шаг 2", exact: true })).toHaveAttribute(
            "aria-selected",
            "true",
        );
        await expect(page.getByRole("button", { name: /Принятые предложения/ })).toContainText("1");
        expect(
            kind === "docx"
                ? await page.locator(".review-card--pending").count()
                : await page.locator(".xlsx-review__proposal").count(),
        ).toBe(pending);
        await opener.click();
        await expect(dialog).toContainText("1. Загрузите");
        await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
        await expect(opener).toBeFocused();
        expect(await keys.innerText()).toBe(before);
    });

for (const theme of ["light", "dark"])
    test(`help stays within a narrow window in ${theme} theme`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.addInitScript((theme) => localStorage.setItem("theme", theme), theme);
        await page.goto("/");
        const dialog = page.getByRole("dialog", { name: TITLE });
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await dialog.getByRole("button", { name: "Что нового", exact: true }).click();
        for (const tab of ["История релизов", "Что умеет Каштанка"]) {
            await dialog.getByRole("tab", { name: tab, exact: true }).click();
            await expect
                .poll(() => dialog.evaluate((element) => element.scrollWidth - element.clientWidth))
                .toBeLessThanOrEqual(1);
            const box = (await dialog.boundingBox())!;
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(390);
            await page.screenshot({
                path: testInfo.outputPath(
                    `${theme}-${tab === "История релизов" ? "history" : "capabilities"}.png`,
                ),
                animations: "disabled",
            });
        }
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(page.getByRole("button", { name: "Инструкция", exact: true })).toBeFocused();
    });

for (const theme of ["light", "dark"])
    test(`guide columns and complete cards fit the actual modal width in ${theme}`, async ({
        page,
    }, testInfo) => {
        await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
        await page.setViewportSize({ width: 1065, height: 1165 });
        await page.goto("/");
        const dialog = page.getByRole("dialog", { name: TITLE });
        await dialog.getByRole("button", { name: "Что нового", exact: true }).click();
        await dialog.getByRole("tab", { name: "Что умеет Каштанка", exact: true }).click();
        for (const width of [1065, 1280, 820, 390]) {
            await page.setViewportSize({ width, height: 1165 });
            await expect
                .poll(() => dialog.evaluate((element) => element.scrollWidth - element.clientWidth))
                .toBeLessThanOrEqual(1);
            const table = dialog.getByRole("grid", { name: "Типы данных и признаки", exact: true });
            if (width >= 1280) {
                await expect(table).toBeVisible();
                await expect
                    .poll(() =>
                        table.evaluate((element) => {
                            const bounds = element.getBoundingClientRect();
                            return Math.max(
                                element.scrollWidth - element.clientWidth,
                                ...[...element.querySelectorAll("th,td")].map((cell) =>
                                    Math.max(
                                        cell.scrollWidth - cell.clientWidth,
                                        cell.getBoundingClientRect().right - bounds.right,
                                    ),
                                ),
                            );
                        }),
                    )
                    .toBeLessThanOrEqual(1);
                await dialog
                    .getByRole("heading", { name: "Что ищем и по каким признакам", exact: true })
                    .scrollIntoViewIfNeeded();
            } else {
                await expect(table).toHaveCount(0);
                await dialog
                    .getByText("Организации", { exact: true })
                    .filter({ visible: true })
                    .scrollIntoViewIfNeeded();
            }
            await page.screenshot({
                path: testInfo.outputPath(`${width}-${theme}-types.png`),
                animations: "disabled",
            });
        }
    });
