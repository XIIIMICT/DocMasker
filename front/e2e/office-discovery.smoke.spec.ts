import { expect, test } from "@playwright/test";

test("new feature cards expose batch and the existing masking/recovery pickers", async ({
    page,
    context,
}, info) => {
    test.skip(process.env.E2E_OFFICE_STAGES !== "true", "Requires isolated enabled Office stages");
    await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    const panel = page.getByRole("region", { name: "Новое Новые возможности" });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("Ограниченный пилот");
    await expect(panel).toContainText("Стандартный RTF из Word пока может быть отклонён");
    const chooser = page.waitForEvent("filechooser");
    await panel.getByRole("button", { name: "Выбрать XLSM", exact: true }).click();
    const maskPicker = await chooser;
    expect(maskPicker.isMultiple()).toBe(false);
    await maskPicker.setFiles([]);
    await panel.getByRole("button", { name: "Открыть пакет", exact: true }).click();
    await expect(page.getByRole("tab", { name: "ZIP · Пакет", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await page.getByRole("tab", { name: /Word \/ Excel/ }).click();
    for (const [width, secret] of [
        [1440, false],
        [390, false],
        [1440, true],
        [390, true],
    ] as const) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(
            (active) => (document.documentElement.dataset.secret = active ? "on" : "off"),
            secret,
        );
        await expect(panel.getByRole("button", { name: "Выбрать RTF", exact: true })).toBeVisible();
        expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
        await page.screenshot({
            path: info.outputPath(`discovery-${width}-${secret ? "secret" : "ordinary"}.png`),
            fullPage: true,
        });
    }
    const recovery = page.waitForEvent("filechooser");
    await panel.getByRole("button", { name: "Перейти к восстановлению", exact: true }).click();
    const recoveryPicker = await recovery;
    expect(recoveryPicker.isMultiple()).toBe(true);
    await recoveryPicker.setFiles([]);
    await expect(page.getByRole("button", { name: /Режим: Демаскировка/ })).toBeVisible();
    await expect(panel).toContainText("Старый YAML восстанавливает только значения");
});
