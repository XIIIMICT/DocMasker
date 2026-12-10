import { expect, test } from "@playwright/test";

test("snow is decorative, secret-only, nonblocking and absent in reduced motion and print", async ({
    page,
}) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto("/login");
    const snow = page.locator(".secret-snow");
    await expect(snow).toBeHidden();
    for (let i = 0; i < 7; i++)
        await page.getByRole("button", { name: "Каштанка среди документов", exact: true }).click();
    await expect(snow).toBeVisible();
    await expect(snow).toHaveAttribute("aria-hidden", "true");
    await expect(snow).toHaveCSS("pointer-events", "none");
    expect(await snow.locator("button,a,input,[tabindex]").count()).toBe(0);
    expect(await snow.locator(".secret-snow__flake").count()).toBe(18);
    const enter = page.getByRole("button", { name: "Войти", exact: true });
    await expect(enter).toHaveCSS("background-color", "rgb(255, 211, 91)");
    const bounds = (await enter.boundingBox())!;
    expect(
        await page.evaluate(
            ({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.textContent?.trim(),
            { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
        ),
    ).toBe("Войти");
    if (process.env.SECRET_UI_REPORT)
        await page.screenshot({ path: `${process.env.SECRET_UI_REPORT}/snow-login-1920.png` });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(snow).toBeHidden();
    await page.emulateMedia({ reducedMotion: "no-preference", media: "print" });
    await expect(snow).toBeHidden();
    await page.emulateMedia({ media: "screen" });
    await enter.click();
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await expect(page.locator(".secret-snow")).toBeVisible();
    const input = page.getByRole("textbox", { name: "Данные для маскировки" });
    await input.fill("Синтетический черновик снег");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.locator(".secret-snow__flake").filter({ visible: true }).count()).toBe(10);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
    );
    if (process.env.SECRET_UI_REPORT)
        await page.screenshot({
            path: `${process.env.SECRET_UI_REPORT}/snow-app-390.png`,
            fullPage: true,
        });
    await page.getByRole("button", { name: "Обычный режим" }).click();
    await expect(page.locator(".secret-snow")).toBeHidden();
    await expect(input).toHaveValue("Синтетический черновик снег");
});
