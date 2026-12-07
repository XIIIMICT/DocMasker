import { expect, test } from "@playwright/test";

test("temporary welcome enters without Telegram and logout returns to the public welcome", async ({
    page,
    context,
}) => {
    test.skip(
        process.env.AUTH_ACCESS_MODE !== "temporary",
        "Requires an explicitly temporary deployment",
    );
    const requested: string[] = [];
    page.on("request", (request) => requested.push(request.url()));
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { name: "«Каштанка»" })).toBeVisible();
    await expect(page.getByRole("note")).toContainText("вне корпоративной сети");
    await expect(page.getByRole("note")).toContainText("на свой страх и риск");
    await expect(page.locator("body")).not.toContainText(/Telegram/i);
    expect((await context.request.get("/api/labels")).status()).toBe(401);
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: "https://example.invalid" },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(403);
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("Три шага");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await expect(page.getByRole("tab", { name: /Excel/ })).toBeVisible();
    expect((await context.request.get("/api/labels")).status()).toBe(200);
    expect(requested.some((url) => /https?:\/\/[^/]*telegram\./i.test(url))).toBe(false);
    const session = (await context.cookies()).find((cookie) => cookie.name === "docmasker_session");
    expect(session?.httpOnly).toBe(true);
    await page.getByRole("button", { name: "Выйти", exact: true }).click();
    await expect(page).toHaveURL(new URL("/login", process.env.AUTH_APP_ORIGIN!).href);
    await expect(page.getByRole("button", { name: "Войти", exact: true })).toBeVisible();
    expect((await context.request.get("/api/labels")).status()).toBe(401);
});
