import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

test("shared recovery visibly includes PDF before loading and restores its own pair", async ({
    page,
    context,
}, info) => {
    const fixtures = process.env.PDF_RESTORE_FIXTURE_DIR;
    test.skip(
        !fixtures || process.env.AUTH_ACCESS_MODE !== "temporary",
        "Requires synthetic PDF pair",
    );
    test.setTimeout(60000);
    if (process.env.E2E_SECRET === "1") {
        await page.addInitScript(() => localStorage.setItem("kashtanka.secret-presentation", "on"));
    }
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
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
    const formats = page.getByRole("tab", { name: "Word / Excel / PDF", exact: true });
    for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(formats).toBeVisible();
        await expect(
            page.getByText(/документ Word, Excel, PDF или TXT вместе с YAML/),
        ).toBeVisible();
        await expect
            .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
            .toBe(true);
        await page.screenshot({
            path: info.outputPath(`recovery-formats-${width}.png`),
            fullPage: true,
        });
    }
    const input = page.locator('input[type="file"][accept*=".docx"]');
    await expect(input).toHaveAttribute("multiple", "");
    expect(await input.getAttribute("accept")).toContain(".pdf");
    await input.setInputFiles([join(fixtures!, "masked.pdf"), join(fixtures!, "keys.yaml")]);
    const restore = page.getByRole("button", { name: "Восстановить PDF", exact: true });
    await expect(restore).toBeEnabled();
    await restore.click();
    const result = page.getByRole("link", { name: "Скачать восстановленный PDF", exact: true });
    await expect(result).toBeVisible({ timeout: 45000 });
    const download = page.waitForEvent("download");
    await result.click();
    const file = await download;
    await file.saveAs(info.outputPath("restored.pdf"));
    expect((await readFile((await file.path())!)).subarray(0, 5).toString()).toBe("%PDF-");
    await expect(formats).toBeVisible();
});
