import { expect, test } from "@playwright/test";

const TITLE = "Каштанка: от документа к безопасной копии";

test.beforeEach(async ({ context }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires local temporary entry");
    const response = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    expect(response.headers().location).not.toContain("error=");
});

test("инструкция открывается при входе, закрывается и доступна для Word и Excel", async ({
    page,
}, testInfo) => {
    await page.goto("/");
    const dialog = page.getByRole("dialog", { name: TITLE });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("1. Загрузите");
    await expect(dialog).toContainText("2. Проверьте");
    await expect(dialog).toContainText("3. Сохраните");
    await expect(dialog.getByText("Заявка в словарь", { exact: true })).toBeVisible();
    await expect(page.locator(".modal__container")).not.toHaveAttribute("data-entering", "true");
    await expect(page.locator(".modal__backdrop")).not.toHaveAttribute("data-entering", "true");
    await page.screenshot({ path: testInfo.outputPath("welcome-desktop.png") });
    await dialog.getByRole("button", { name: "Понятно, начать работу" }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole("tab", { name: /Excel/ }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Инструкция", exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Инструкция", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: "Инструкция", exact: true })).toBeFocused();
});

for (const theme of ["light", "dark"]) {
    test(`инструкция помещается на телефоне в теме ${theme}`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
        await page.goto("/");
        const dialog = page.getByRole("dialog", { name: TITLE });
        await expect(dialog).toBeVisible();
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect(page.locator(".modal__container")).not.toHaveAttribute(
            "data-entering",
            "true",
        );
        await expect(page.locator(".modal__backdrop")).not.toHaveAttribute("data-entering", "true");
        const bounds = (await dialog.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
        expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
            true,
        );
        const firstCard = (await dialog.getByText("1. Загрузите", { exact: true }).boundingBox())!;
        const secondCard = (await dialog.getByText("2. Проверьте", { exact: true }).boundingBox())!;
        expect(secondCard.y).toBeGreaterThan(firstCard.y);
        await page.screenshot({ path: testInfo.outputPath(`welcome-mobile-${theme}.png`) });
        await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
        await expect(dialog).toBeHidden();
    });
}
