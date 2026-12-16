import { expect, test } from "@playwright/test";

test("temporary re-entry keeps the browser's welcome preference", async ({
    page,
    browser,
    baseURL,
}) => {
    test.skip(!process.env.AUTH_APP_ORIGIN, "Requires the temporary sign-in stand");
    const origin = process.env.AUTH_APP_ORIGIN!;
    const hide = "Больше не показывать это окно";
    async function signIn(current: typeof page) {
        await current.request.post("/api/auth/temporary", {
            headers: { Origin: origin },
            maxRedirects: 0,
        });
        await current.goto("/");
    }

    await signIn(page);
    await page.getByText(hide, { exact: true }).click();
    await page.getByRole("button", { name: "Закрыть инструкцию", exact: true }).click();
    await page.context().clearCookies();
    await signIn(page);
    await expect(page.getByText(hide, { exact: true })).toBeHidden();
    const instruction = page.getByRole("button", { name: "Инструкция", exact: true });
    await instruction.click();
    await page.getByRole("button", { name: "Что нового", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "Показывать при загрузке" })).not.toBeChecked();
    await page.getByText("Показывать при загрузке", { exact: true }).click();
    await page.context().clearCookies();
    await signIn(page);
    await expect(page.getByText(hide, { exact: true })).toBeVisible();

    const other = await browser.newPage({ baseURL });
    try {
        await signIn(other);
        await expect(other.getByText(hide, { exact: true })).toBeVisible();
    } finally {
        await other.close();
    }
});
