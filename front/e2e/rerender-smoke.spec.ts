import { expect, test } from "@playwright/test";

import { attachMaskedPair } from "./masked-pair";

test("editing keys invalidates the restored preview until explicit recovery", async ({
    page,
    context,
}) => {
    if (process.env.AUTH_ACCESS_MODE === "temporary") {
        const login = await context.request.post("/api/auth/temporary", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            maxRedirects: 0,
        });
        expect(login.status()).toBe(303);
    }
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("button", { name: /Режим:/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
    await attachMaskedPair(page);
    await page.getByRole("button", { name: "Восстановить данные" }).click();
    // The restored preview highlights the two restored values.
    const surface = page.locator(".docx-viewer__surface").last();
    await expect(surface.locator("mark.docx-marker")).toHaveCount(2, { timeout: 30000 });
    const before = await surface.locator("p").first().innerText();

    await page.getByRole("tab", { name: "Ключи демаскировки" }).click();
    await page
        .getByRole("textbox", { name: "Ключи демаскировки" })
        .fill(
            "Физлица:\n  - Иван Петров\nНомера телефонов:\n  - '+7 900 123-45-67'\nОрганизации:\n  - ООО «Тест»",
        );
    await expect(surface).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Скачать файл" })).toBeDisabled();
    await page.getByRole("button", { name: "Восстановить данные" }).click();
    await expect(surface.locator("mark.docx-marker")).toHaveCount(2);
    expect(await surface.locator("p").first().innerText()).toBe(before);
});
