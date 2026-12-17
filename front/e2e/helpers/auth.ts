import { expect, type Page } from "@playwright/test";

export const DEFAULT_E2E_USERNAME = "docmasker-e2e-one";
export const DEFAULT_E2E_PASSWORD = "DocMasker-e2e-1!";

export async function loginWithKeycloak(
    page: Page,
    {
        username = process.env.E2E_AUTH_USERNAME ?? DEFAULT_E2E_USERNAME,
        password = process.env.E2E_AUTH_PASSWORD ?? DEFAULT_E2E_PASSWORD,
        path = "/",
    }: { username?: string; password?: string; path?: string } = {},
): Promise<void> {
    await page.goto(path);
    const usernameField = page.locator("#username");
    await expect(usernameField).toBeVisible({ timeout: 20_000 });
    await usernameField.fill(username);
    await page.locator("#password").fill(password);
    await page.locator("#kc-login").click();
    await expect(page.locator(".profile-pill")).toBeVisible({ timeout: 30_000 });
}
