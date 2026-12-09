import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

const flagOff = process.env.E2E_PALETTE_FLAG_OFF === "true";
const archive = process.env.PALETTE_ARTIFACTS;

test("pre-paint gate refuses preseeded corporate when disabled", async ({ page }) => {
    test.skip(!flagOff, "Run on the flag-off instance");
    await page.addInitScript(() => {
        localStorage.setItem("kashtanka.palette", "corporate");
        localStorage.setItem("theme", "dark");
        const seen: string[] = [];
        Object.assign(window, { paletteFrames: seen });
        new MutationObserver(() => {
            seen.push(document.documentElement.dataset.theme ?? "");
        }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-theme"] });
    });
    await page.goto("/login");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "default");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.getByRole("tablist", { name: "Палитра" })).toHaveCount(0);
    expect(
        await page.evaluate(() => (window as unknown as { paletteFrames: string[] }).paletteFrames),
    ).not.toContain("corporate");
});

test("keyboard login selection, reload, appearance, draft and native disabled", async ({
    page,
}) => {
    test.skip(flagOff, "Requires the enabled instance");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
        if (message.type() === "error" && /hydrat|cannot be a descendant/i.test(message.text()))
            errors.push(message.text());
    });
    await page.goto("/login");
    await page.getByRole("tab", { name: "Текущая палитра" }).click();
    if (archive)
        await page.screenshot({ animations: "disabled", path: `${archive}/login-before.png` });
    await page.getByRole("tab", { name: "Текущая палитра" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Корпоративная палитра" })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme", "corporate");
    if (archive)
        await page.screenshot({ animations: "disabled", path: `${archive}/login-after.png` });
    await page.reload();
    await expect(page.getByRole("tab", { name: "Корпоративная палитра" })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await expect(page.getByRole("tab", { name: "Корпоративная палитра" })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    const draft = page.getByRole("textbox", { name: "Данные для маскировки" });
    await draft.fill("Синтетический черновик: Иван Иванов");
    await page.getByRole("tab", { name: "Текущая палитра" }).click();
    await expect(draft).toHaveValue("Синтетический черновик: Иван Иванов");
    if (archive)
        await page.screenshot({ animations: "disabled", path: `${archive}/app-before.png` });
    await page.getByRole("tab", { name: "Тёмная", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    const bg = await page.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toBe("rgb(247, 247, 247)");
    const brightness = await page.locator("body").evaluate((el) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = getComputedStyle(el).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return Array.from(ctx.getImageData(0, 0, 1, 1).data)
            .slice(0, 3)
            .reduce((a, b) => a + b, 0);
    });
    expect(brightness).toBeLessThan(150);
    await page.getByRole("tab", { name: "Корпоративная палитра" }).click();
    await expect(draft).toHaveValue("Синтетический черновик: Иван Иванов");
    const disabled = page.getByRole("button", {
        name: "Скачать ключи восстановления (.yaml)",
        exact: true,
    });
    await expect(disabled).toBeDisabled();
    expect(await disabled.evaluate((el) => (el as HTMLButtonElement).disabled)).toBe(true);
    expect(await disabled.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    await page.getByRole("tab", { name: "Светлая", exact: true }).click();
    if (archive)
        await page.screenshot({ animations: "disabled", path: `${archive}/app-after.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
    );
    await page.getByRole("tab", { name: "Корпоративная палитра" }).focus();
    if (archive)
        await page.screenshot({ animations: "disabled", path: `${archive}/app-narrow-focus.png` });
    await page.reload();
    await expect(page.getByRole("tab", { name: "Корпоративная палитра" })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    expect(errors).toEqual([]);
});

for (const kind of ["docx", "xlsx"] as const)
    test(`${kind}: palette preserves selected source and accepted decisions`, async ({
        page,
        context,
    }) => {
        test.skip(flagOff, "Requires the enabled instance");
        await context.request.post("/api/auth/temporary", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            maxRedirects: 0,
        });
        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await page.getByRole("tab", { name: "Текущая палитра" }).click();
        await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
        await page.setInputFiles(`input[type="file"][accept*=".${kind}"]`, {
            name: `synthetic.${kind}`,
            mimeType: "application/octet-stream",
            buffer: await readFile(
                new URL(`./fixtures/review-attributes.${kind}`, import.meta.url),
            ),
        });
        await page.getByRole("button", { name: /Начать (анализ|проверку предложений)/ }).click();
        const active = page.locator(
            kind === "docx" ? ".review-card.is-selected" : ".xlsx-review__proposal.is-selected",
        );
        await expect(active).toBeVisible();
        if (archive)
            await page.screenshot({
                animations: "disabled",
                path: `${archive}/${kind}-before.png`,
            });
        await active.getByRole("button", { name: "Принять", exact: true }).click();
        const accepted = page.getByRole("button", { name: /Принятые предложения/ });
        await expect(accepted).toContainText("1");
        const sourceText = (await active.textContent())!;
        await page.getByRole("tab", { name: "Корпоративная палитра" }).click();
        await expect(accepted).toContainText("1");
        await expect(active).toHaveText(sourceText);
        expect(await active.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
            "rgb(243, 244, 246)",
        );
        await expect
            .poll(() =>
                active
                    .getByRole("button", { name: "Принять", exact: true })
                    .evaluate((el) => getComputedStyle(el).backgroundColor),
            )
            .toBe("rgb(21, 121, 100)");
        if (archive)
            await page.screenshot({ animations: "disabled", path: `${archive}/${kind}-after.png` });
        for (const appearance of ["Тёмная", "Светлая"]) {
            await page.getByRole("tab", { name: appearance, exact: true }).click();
            const contrast = await active.evaluate((card) => {
                const canvas = document.createElement("canvas");
                canvas.width = canvas.height = 1;
                const ctx = canvas.getContext("2d")!;
                const luminance = (rgb: number[]) =>
                    rgb
                        .slice(0, 3)
                        .map((v) => {
                            v /= 255;
                            return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
                        })
                        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
                return [
                    ...card.querySelectorAll(
                        ".chip, .review-card__actions .button, .xlsx-review__proposal-actions .button, strong, p",
                    ),
                ]
                    .filter((el) => el.textContent?.trim())
                    .map((el) => {
                        ctx.fillStyle = "white";
                        ctx.fillRect(0, 0, 1, 1);
                        const chain: Element[] = [];
                        let node: Element | null = el;
                        while (node) {
                            chain.unshift(node);
                            node = node.parentElement;
                        }
                        for (const ancestor of chain) {
                            ctx.fillStyle = getComputedStyle(ancestor).backgroundColor;
                            ctx.fillRect(0, 0, 1, 1);
                        }
                        const bg = Array.from(ctx.getImageData(0, 0, 1, 1).data);
                        ctx.fillStyle = getComputedStyle(el).color;
                        ctx.fillRect(0, 0, 1, 1);
                        const fg = Array.from(ctx.getImageData(0, 0, 1, 1).data);
                        const a = luminance(bg),
                            b = luminance(fg);
                        return {
                            text: el.textContent!.trim(),
                            ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
                        };
                    });
            });
            for (const item of contrast)
                expect(item.ratio, `${appearance}: ${item.text}`).toBeGreaterThanOrEqual(4.5);
            for (const width of [1280, 390]) {
                await page.setViewportSize({ width, height: 900 });
                await expect
                    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
                    .toBeLessThanOrEqual(width);
                if (archive)
                    await page.screenshot({
                        animations: "disabled",
                        path: `${archive}/${kind}-${appearance}-${width}.png`,
                    });
            }
            await page.setViewportSize({ width: 1280, height: 900 });
        }
        await active.getByRole("button", { name: "Отклонить", exact: true }).click();
        await page.getByRole("tab", { name: "Текущая палитра" }).click();
        await expect(accepted).toContainText("1");
    });

test("corporate button states retain rounded groups and distinct keyboard focus", async ({
    page,
    context,
}, info) => {
    test.skip(flagOff, "Enabled instance only");
    await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: "Корпоративная палитра" }).click();
    await page.getByRole("tab", { name: "Светлая", exact: true }).click();
    await page
        .getByRole("textbox", { name: "Данные для маскировки" })
        .fill("Синтетический черновик");
    const primary = page.getByRole("button", { name: "Замаскировать", exact: true });
    await expect
        .poll(() => primary.evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe("rgb(21, 121, 100)");
    await primary.hover();
    await expect
        .poll(() => primary.evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe("rgb(17, 102, 83)");
    await page.screenshot({ animations: "disabled", path: info.outputPath("hover.png") });
    await page.mouse.down();
    await expect
        .poll(() => primary.evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe("rgb(13, 82, 67)");
    await page.screenshot({ animations: "disabled", path: info.outputPath("pressed.png") });
    await page.mouse.move(1, 1);
    await page.mouse.up();
    await page.getByRole("button", { name: "Выбрать файл", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(primary).toBeFocused();
    expect(await primary.evaluate((el) => getComputedStyle(el).outlineColor)).toBe(
        "rgb(13, 82, 67)",
    );
    await page.screenshot({ animations: "disabled", path: info.outputPath("keyboard-action.png") });
    await page.getByRole("tab", { name: "Текущая палитра" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Корпоративная палитра" })).toBeFocused();
    const lists = page.locator(".app-header .tabs__list");
    for (const list of await lists.all()) {
        expect(await list.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
    }
    const disabled = page.getByRole("button", {
        name: "Скачать ключи восстановления (.yaml)",
        exact: true,
    });
    await expect(disabled).toBeDisabled();
    expect(await disabled.evaluate((el) => getComputedStyle(el).borderTopColor)).toBe(
        "rgba(0, 0, 0, 0)",
    );
    await page.screenshot({
        animations: "disabled",
        path: info.outputPath("keyboard-header-and-disabled.png"),
    });
});

test("both existing login variants keep artwork and readable error in each appearance and palette", async ({
    page,
}, info) => {
    test.skip(flagOff, "Enabled instance only");
    for (const variant of ["/login", "/login/alternative"]) {
        for (const appearance of ["light", "dark"]) {
            await page.goto(variant);
            await page.evaluate((value) => localStorage.setItem("theme", value), appearance);
            await page.goto(`${variant}?error=setup`);
            await expect(
                page.getByRole("alert").filter({ hasText: "Вход пока не настроен" }),
            ).toContainText("Вход пока не настроен");
            for (const palette of ["Текущая", "Корпоративная"]) {
                await page.getByRole("tab", { name: `${palette} палитра` }).click();
                await expect(
                    page.getByRole("button", { name: "Войти", exact: true }),
                ).toBeVisible();
                expect(
                    await page.evaluate(() => document.documentElement.scrollWidth),
                ).toBeLessThanOrEqual(1280);
                await page.screenshot({
                    animations: "disabled",
                    path: info.outputPath(
                        `${variant.endsWith("alternative") ? "alternative" : "classic"}-${appearance}-${palette}.png`,
                    ),
                    fullPage: true,
                });
            }
        }
    }
});

test("first corporate entry respects an explicitly saved current palette", async ({ page }) => {
    test.skip(flagOff, "Enabled instance only");
    await page.goto("/login");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "corporate");
    await expect(page.getByRole("tab", { name: "Корпоративная палитра" })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await page.getByRole("tab", { name: "Текущая палитра" }).click();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "default");
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "default");
});
