import { expect, test } from "@playwright/test";

test("Office formats use the shared picker and batch and recovery stay in their own modes", async ({
    page,
    context,
}, info) => {
    test.skip(process.env.E2E_OFFICE_STAGES !== "true", "Requires isolated enabled Office stages");
    await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    await page.goto("/");
    const closeGuide = page.getByRole("button", { name: "Закрыть инструкцию" });
    await closeGuide.waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
    if (await closeGuide.isVisible()) await closeGuide.click();
    const upload = page.getByRole("button", { name: "Выбрать файл", exact: true });
    const office = page.getByRole("tab", { name: /^Word \/ Excel/ });
    const extensions = office.getByText(".docx, .xlsx, .xlsm, .rtf", { exact: true });
    await expect(page.getByText(/RTF: на выходе DOCX/)).toBeVisible();
    await expect(page.getByText(/XLSM: на выходе XLSX без VBA/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Выбрать RTF", exact: true })).toHaveCount(0);
    const chooser = page.waitForEvent("filechooser");
    await upload.click();
    const maskPicker = await chooser;
    expect(maskPicker.isMultiple()).toBe(false);
    await maskPicker.setFiles([]);
    await page.getByRole("tab", { name: "ZIP · Пакет", exact: true }).click();
    await expect(page.getByRole("tab", { name: "ZIP · Пакет", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await office.click();
    for (const [width, secret] of [
        [1440, false],
        [390, false],
        [320, false],
        [1440, true],
        [390, true],
    ] as const) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(
            (active) => (document.documentElement.dataset.secret = active ? "on" : "off"),
            secret,
        );
        await expect(upload).toBeVisible();
        await expect(extensions).toBeVisible();
        await expect(page.getByRole("tab", { name: "ZIP · Пакет", exact: true })).toBeInViewport({
            ratio: 0.98,
        });
        expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
        await page.screenshot({
            path: info.outputPath(`discovery-${width}-${secret ? "secret" : "ordinary"}.png`),
            fullPage: true,
        });
    }
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
    const recovery = page.waitForEvent("filechooser");
    await page
        .getByRole("button", { name: "Документ и YAML или ZIP-комплект", exact: true })
        .click();
    const recoveryPicker = await recovery;
    expect(recoveryPicker.isMultiple()).toBe(true);
    await recoveryPicker.setFiles([]);
    await expect(page.getByRole("button", { name: /Режим: Демаскировка/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: "ZIP · Пакет", exact: true })).toHaveCount(0);
});
