import { expect, test } from "@playwright/test";

import { loginWithKeycloak } from "./helpers/auth";

test("Keycloak login returns to the masker and creates an application session", async ({
    browser,
    baseURL,
}) => {
    const appUrl = baseURL ?? "http://127.0.0.1:5001";
    const context = await browser.newContext({
        baseURL: appUrl,
        storageState: { cookies: [], origins: [] },
    });
    try {
        const page = await context.newPage();
        await loginWithKeycloak(page);
        const sessionCookies = await context.cookies(appUrl);
        expect(
            sessionCookies.some((cookie) => cookie.name === "dm_session" && cookie.httpOnly),
        ).toBe(true);
        await expect(page.locator(".profile-pill")).toBeVisible();
    } finally {
        await context.close();
    }
});

test("an unauthenticated API request is rejected without a session cookie", async ({
    browser,
    baseURL,
}) => {
    const appUrl = baseURL ?? "http://127.0.0.1:5001";
    const context = await browser.newContext({
        baseURL: appUrl,
        storageState: { cookies: [], origins: [] },
    });
    try {
        const response = await context.request.get("/api/labels");
        expect(response.status()).toBe(401);
        await expect(response.json()).resolves.toMatchObject({ code: "unauthorized" });
    } finally {
        await context.close();
    }
});

test("the profile modal shows identity and confirms logout", async ({ page, context }) => {
    await page.goto("/");
    await page.locator(".profile-pill").click();
    const modal = page.locator(".profile-modal");
    await expect(modal).toBeVisible();
    await expect(modal.locator("input").nth(1)).toHaveValue("docmasker-e2e-one@example.test");
    await modal.locator(".profile-modal__logout").click();
    const confirmation = page.getByRole("alertdialog");
    await expect(confirmation).toBeVisible();
    await confirmation.locator(".profile-modal__logout-confirm").click();
    await expect(page).toHaveURL(/\/signed-out$/);
    expect((await context.cookies()).some((cookie) => cookie.name === "dm_session")).toBe(false);
});

test("the header logout action confirms before ending the session", async ({ page, context }) => {
    await page.goto("/");
    await page.locator(".app-header__logout").click();
    const confirmation = page.getByRole("alertdialog");
    await expect(confirmation).toBeVisible();
    await confirmation.locator(".logout-confirmation__confirm").click();
    await expect(page).toHaveURL(/\/signed-out$/);
    expect((await context.cookies()).some((cookie) => cookie.name === "dm_session")).toBe(false);
});

test("profile theme is saved and restored from the user session", async ({ page }) => {
    await page.goto("/");
    await page.locator(".profile-pill").click();
    const modal = page.locator(".profile-modal");
    await expect(modal).toBeVisible();

    const selected = await modal
        .locator(".theme-selector button[aria-checked=true]")
        .getAttribute("data-theme");
    let originalTheme: "system" | "light" | "dark" = "system";
    if (selected === "light" || selected === "dark") originalTheme = selected;
    const targetTheme = originalTheme === "dark" ? "light" : "dark";

    try {
        await modal.locator(`.theme-selector button[data-theme="${targetTheme}"]`).click();
        await modal.locator(".profile-modal__save").click();
        await expect(modal).toBeHidden();
        await page.reload();
        await page.locator(".profile-pill").click();
        await expect(
            modal.locator(`.theme-selector button[data-theme="${targetTheme}"]`),
        ).toHaveAttribute("aria-checked", "true");
    } finally {
        try {
            await page.goto("/");
            await page.locator(".profile-pill").click();
            await modal.locator(`.theme-selector button[data-theme="${originalTheme}"]`).click();
            await modal.locator(".profile-modal__save").click();
            await expect(modal).toBeHidden();
        } catch {
            // Keep an e2e failure from leaving the shared synthetic user on a modified theme.
        }
    }
});

test("header theme switcher persists the selected theme", async ({ page }) => {
    await page.goto("/");
    const switcher = page.locator(".theme-tabs");
    const selected = await switcher.getByRole("tab", { selected: true }).getAttribute("aria-label");
    let originalTheme: "system" | "light" | "dark" = "system";
    if (selected === "Светлая") originalTheme = "light";
    if (selected === "Тёмная") originalTheme = "dark";
    const targetTheme = originalTheme === "dark" ? "light" : "dark";
    const themeNames = {
        system: "Системная",
        light: "Светлая",
        dark: "Тёмная",
    } as const;

    async function selectTheme(theme: "system" | "light" | "dark") {
        const responsePromise = page.waitForResponse(
            (response) =>
                response.url().endsWith("/api/auth/profile") &&
                response.request().method() === "PATCH",
        );
        await switcher.getByRole("tab", { name: themeNames[theme] }).click();
        const response = await responsePromise;
        expect(response.ok()).toBe(true);
    }

    try {
        await selectTheme(targetTheme);
        await page.reload();
        await expect(
            switcher.getByRole("tab", { name: themeNames[targetTheme], selected: true }),
        ).toBeVisible();
    } finally {
        try {
            await page.goto("/");
            await selectTheme(originalTheme);
            await page.reload();
        } catch {
            // Keep an e2e failure from leaving the shared synthetic user on a modified theme.
        }
    }
});
