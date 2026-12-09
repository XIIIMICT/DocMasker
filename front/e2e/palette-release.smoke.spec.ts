import { expect, test } from "@playwright/test";

import manifest from "../package.json" with { type: "json" };

test.beforeEach(async () => {
    test.skip(
        process.env.AUTH_ACCESS_MODE !== "temporary" || process.env.E2E_PALETTE_RELEASE !== "true",
        "Requires an explicitly enabled palette release and synthetic temporary entry",
    );
});

test("palette release: corporate first entry, explicit current persists and runtime routes agree", async ({
    page,
}) => {
    // A fresh context has no stored palette. Default selection is independent
    // of the separate light/dark preference and must work before ordinary login.
    await page.goto("/login");
    await expect(page.locator("html")).toHaveAttribute("data-palette-test", "true");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "corporate");
    await expect(
        page.getByRole("tab", { name: "Корпоративная палитра", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Текущая палитра", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "default");
    expect(await page.evaluate(() => localStorage.getItem("kashtanka.palette"))).toBe("default");
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    const welcome = page.getByRole("button", { name: "Закрыть инструкцию" });
    await page.addLocatorHandler(welcome, async () => {
        await welcome.click();
    });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "default");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "default");
    await page.getByRole("tab", { name: "Корпоративная палитра", exact: true }).click();
    await page.getByRole("tab", { name: "Тёмная", exact: true }).click();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "corporate");
    await expect(page.locator("html")).toHaveClass(/dark/);
    // This existing route used to be prerendered while login/home were dynamic.
    await page.goto("/pdf-to-docx");
    await expect(page.locator("html")).toHaveAttribute("data-palette-test", "true");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "corporate");
    await expect(
        page.getByRole("tab", { name: "Корпоративная палитра", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
});

test("palette release: current build is present in authored operator history", async ({ page }) => {
    await page.goto("/login");
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("button", { name: "Инструкция", exact: true }).click();
    await page.getByRole("button", { name: "Что нового", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(manifest.version);
    await expect(dialog).toContainText("Корпоративная палитра");
});
