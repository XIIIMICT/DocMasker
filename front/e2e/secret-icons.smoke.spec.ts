import { expect, test } from "@playwright/test";

test("game artwork replaces UI icons before paint and restores ordinary controls without losing the draft", async ({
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
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const source = page.getByRole("textbox", { name: "Данные для маскировки", exact: true });
    await source.fill("Учебный черновик сохраняется при смене оформления");
    await expect(page.locator(".game-icon").filter({ visible: true })).toHaveCount(0);
    const peer = await context.newPage();
    await peer.goto("/");
    await peer.evaluate(() => localStorage.setItem("kashtanka.secret-presentation", "on"));
    await expect(page.locator("html")).toHaveAttribute("data-secret", "on");
    await expect(page.locator(".ordinary-icon").filter({ visible: true })).toHaveCount(0);
    await expect(page.locator(".brand__icon")).toBeVisible();
    await expect(source).toHaveValue("Учебный черновик сохраняется при смене оформления");
    await expect(page.locator(".game-loot")).toHaveCount(0);
    await expect(
        page.getByRole("tab", { name: /PDF · скан/ }).locator('[data-game-icon="pdf"]'),
    ).toBeVisible();
    await expect(
        page.locator('.upload-dropzone [data-game-icon="upload"]').filter({ visible: true }),
    ).toHaveCount(1);
    const inks = await page
        .locator(".game-icon:visible .game-icon__drawing :is(path,circle)")
        .evaluateAll((nodes) => [
            ...new Set(
                nodes.flatMap((el) => [getComputedStyle(el).fill, getComputedStyle(el).stroke]),
            ),
        ]);
    expect(
        inks.some((ink) => {
            const rgb = ink.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
            return (
                rgb && Number(rgb[2]) > Number(rgb[1]) + 10 && Number(rgb[2]) > Number(rgb[3]) + 5
            );
        }),
    ).toBe(false);
    for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect
            .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
            .toBe(true);
        await page.screenshot({ path: info.outputPath(`game-icons-${width}.png`), fullPage: true });
    }
    await page.getByRole("button", { name: "Обычный режим", exact: true }).click();
    await expect(page.locator(".game-icon").filter({ visible: true })).toHaveCount(0);
    await expect(page.locator(".brand__icon")).toBeVisible();
    await expect(source).toHaveValue("Учебный черновик сохраняется при смене оформления");
    await peer.close();
});
