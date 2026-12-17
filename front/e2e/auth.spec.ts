import { randomUUID } from "node:crypto";

import { expect, test, type APIResponse, type BrowserContext } from "@playwright/test";

import type { JobAccepted } from "../src/shared/api/jobs-types";
import { expectNoWcagViolations } from "./helpers/a11y";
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
        const path = "/?tab=mask&filter=one&filter=two";
        await loginWithKeycloak(page, { path });
        await expect(page).toHaveURL(new URL(path, appUrl).href);
        const sessionCookies = await context.cookies(appUrl);
        expect(
            sessionCookies.some((cookie) => cookie.name === "dm_session" && cookie.httpOnly),
        ).toBe(true);
        await expect(page.locator(".profile-pill")).toBeVisible();
    } finally {
        await context.close();
    }
});

async function expectApiError(response: APIResponse, status: number, code: string) {
    expect(response.status()).toBe(status);
    expect(response.headers()["cache-control"]).toContain("no-store");
    const requestId = response.headers()["x-request-id"];
    expect(requestId).toBeTruthy();
    const body = await response.json();
    expect(body).toEqual({ code, detail: expect.any(String), request_id: requestId });
    return body.detail;
}

test("authenticated writes require the configured browser origin", async ({ context }) => {
    for (const origin of [undefined, "https://other.example.test"]) {
        const response = await context.request.post("/api/mask", {
            headers: origin ? { Origin: origin } : {},
            data: { text: "synthetic" },
        });
        await expectApiError(response, 403, "origin_forbidden");
    }
});

test("two Keycloak users cannot share, inspect, download or cancel each other's jobs", async ({
    baseURL,
    browser,
    context,
}) => {
    const appUrl = baseURL ?? "http://127.0.0.1:5001";
    const second = await browser.newContext({
        baseURL: appUrl,
        storageState: { cookies: [], origins: [] },
    });
    const headers = { Origin: new URL(appUrl).origin };
    const multipart = { kind: "mask_text", text: `Synthetic test ${randomUUID()}` };
    async function submit(owner: BrowserContext): Promise<JobAccepted> {
        const response = await owner.request.post("/api/jobs", { headers, multipart });
        expect(response.status()).toBe(202);
        return response.json();
    }
    try {
        await loginWithKeycloak(await second.newPage(), {
            username: process.env.E2E_AUTH_SECOND_USERNAME ?? "docmasker-e2e-two",
            password: process.env.E2E_AUTH_SECOND_PASSWORD ?? "DocMasker-e2e-2!",
        });
        const [firstJob, secondJob] = await Promise.all([submit(context), submit(second)]);
        expect(firstJob.job_id).toBeTruthy();
        expect(secondJob.job_id).toBeTruthy();
        expect(firstJob.job_id).not.toBe(secondJob.job_id);
        for (const [other, job] of [
            [second, firstJob],
            [context, secondJob],
        ] as const) {
            const missing = `/api/jobs/${randomUUID()}`;
            for (const [method, suffix] of [
                ["GET", ""],
                ["GET", "/result"],
                ["DELETE", ""],
            ] as const) {
                const details = [];
                for (const path of [job.status_url, missing]) {
                    const response = await other.request.fetch(path + suffix, { method, headers });
                    details.push(await expectApiError(response, 404, "job_not_found"));
                }
                expect(details[0]).toBe(details[1]);
            }
        }
        for (const [owner, job] of [
            [context, firstJob],
            [second, secondJob],
        ] as const) {
            await expect
                .poll(
                    async () => {
                        const status = await owner.request.get(job.status_url);
                        return (await status.json()).status;
                    },
                    { timeout: 15_000 },
                )
                .toBe("succeeded");
            const archive = await owner.request.get(job.result_url);
            expect(archive.status()).toBe(200);
            expect(archive.headers()["content-type"]).toContain("application/zip");
            expect(archive.headers()["cache-control"]).toContain("no-store");
            expect((await archive.body()).subarray(0, 2).toString()).toBe("PK");
        }
    } finally {
        await second.close();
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
    await expect(modal.getByLabel("ФИО")).toHaveValue("Test One");
    await expect(modal.getByLabel("Email")).toHaveValue("docmasker-e2e-one@example.test");
    await modal.locator(".profile-modal__logout").click();
    const confirmation = page.getByRole("alertdialog");
    await expect(confirmation).toBeVisible();
    await confirmation.locator(".profile-modal__logout-confirm").click();
    await expect(page).toHaveURL(/\/signed-out$/);
    expect((await context.cookies()).some((cookie) => cookie.name === "dm_session")).toBe(false);
});

test("only the profile offers logout and theme settings at both header sizes", async ({ page }) => {
    await page.goto("/");
    const header = page.getByRole("banner");
    for (const width of [390, 1366]) {
        // The narrow profile position falls inside the wide mode hover trigger.
        await page.mouse.move(1, 400);
        await page.setViewportSize({ width, height: 844 });
        await expect(header.getByRole("button", { name: "Выйти" })).toHaveCount(0);
        await expect(header.getByRole("tablist")).toHaveCount(0);
        await expect(header.locator(".theme-selector")).toHaveCount(0);
        await expect(header.locator(".profile-pill")).toBeInViewport({ ratio: 1 });
        await expect(header.locator(".support-link")).toBeInViewport({ ratio: 1 });
        await header.locator(".profile-pill").click();
        const modal = page.locator(".profile-modal");
        await expect(modal.getByRole("button", { name: "Выйти" })).toBeVisible();
        await expect(modal.locator(".theme-selector button")).toHaveCount(3);
        await expectNoWcagViolations(page, `profile / ${width}`);
        await page.keyboard.press("Escape");
        await expect(modal).toBeHidden();
    }
});

test("profile theme persists across tabs and a fresh Keycloak login", async ({
    page,
    browser,
    baseURL,
}) => {
    await page.goto("/");
    await page.locator(".profile-pill").click();
    const modal = page.locator(".profile-modal");
    await expect(modal).toBeVisible();

    const selected = await modal
        .locator(".theme-selector button[aria-checked=true]")
        .getAttribute("data-preference");
    let originalTheme: "system" | "light" | "dark" = "system";
    if (selected === "light" || selected === "dark") originalTheme = selected;
    const targetTheme = originalTheme === "dark" ? "light" : "dark";

    try {
        await modal.locator(`.theme-selector button[data-preference="${targetTheme}"]`).click();
        await modal.locator(".profile-modal__save").click();
        await expect(modal).toBeHidden();
        const secondTab = await page.context().newPage();
        await secondTab.goto("/");
        const fresh = await browser.newContext({
            baseURL: baseURL ?? "http://127.0.0.1:5001",
            storageState: { cookies: [], origins: [] },
        });
        try {
            const signedInAgain = await fresh.newPage();
            await loginWithKeycloak(signedInAgain);
            for (const tab of [secondTab, signedInAgain]) {
                await expect(tab.locator("html")).toHaveClass(new RegExp(`\\b${targetTheme}\\b`));
            }
            await signedInAgain.locator(".profile-pill").click();
            await expect(
                signedInAgain.locator(
                    `.profile-modal .theme-selector button[data-preference="${targetTheme}"]`,
                ),
            ).toHaveAttribute("aria-checked", "true");
        } finally {
            await fresh.close();
            await secondTab.close();
        }
    } finally {
        try {
            await page.goto("/");
            await page.locator(".profile-pill").click();
            await modal
                .locator(`.theme-selector button[data-preference="${originalTheme}"]`)
                .click();
            await modal.locator(".profile-modal__save").click();
            await expect(modal).toBeHidden();
        } catch {
            // Keep an e2e failure from leaving the shared synthetic user on a modified theme.
        }
    }
});

test("cancelling logout and dismissing the profile discards an unsaved theme", async ({ page }) => {
    await page.goto("/");
    const profile = page.locator(".profile-pill");
    const modal = page.locator(".profile-modal");
    await profile.click();
    const selected = modal.locator(".theme-selector button[aria-checked=true]");
    const initial = await selected.getAttribute("data-preference");
    const next = initial === "dark" ? "light" : "dark";
    await modal.locator(`[data-preference="${next}"]`).click();
    await expect(modal.locator(".profile-modal__save")).toBeEnabled();
    await modal.getByRole("button", { name: "Выйти" }).click();
    const confirmation = page.getByRole("alertdialog");
    await confirmation.getByRole("button", { name: "Отмена" }).click();
    await expect(confirmation).toBeHidden();
    await expect(modal).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();
    await profile.click();
    await expect(selected).toHaveAttribute("data-preference", initial ?? "");
    await expect(modal.locator(".profile-modal__save")).toBeDisabled();
});
