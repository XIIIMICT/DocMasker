import { expect, test } from "@playwright/test";

for (const appearance of ["default", "corporate", "secret"])
    for (const theme of ["light", "dark"])
        test(`security help is complete, accessible and preserves the draft in ${appearance} ${theme}`, async ({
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
            await page.addInitScript(
                ({ appearance, theme }) => {
                    localStorage.setItem("theme", theme);
                    localStorage.setItem(
                        "kashtanka.palette",
                        appearance === "default" ? "default" : "corporate",
                    );
                    localStorage.setItem(
                        "kashtanka.secret-presentation",
                        appearance === "secret" ? "on" : "off",
                    );
                },
                { appearance, theme },
            );
            await page.goto("/");
            await expect(page.locator("html")).toHaveClass(new RegExp(theme));
            await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
            const source = page.getByRole("textbox", {
                name: "Данные для маскировки",
                exact: true,
            });
            await source.fill("Учебный черновик остаётся после чтения ИБ");
            const opener = page.getByRole("button", { name: "Инструкция", exact: true });
            await opener.click();
            const dialog = page.getByRole("dialog");
            await dialog.getByRole("button", { name: "Что нового", exact: true }).click();
            const tab = dialog.getByRole("tab", { name: "ИБ", exact: true });
            await tab.click();
            await expect(tab).toHaveAttribute("aria-selected", "true");
            const article = dialog.getByRole("article", { name: "Информационная безопасность" });
            const logo = article.getByRole("img", { name: "Росхим — информационная безопасность" });
            await expect(logo).toBeVisible();
            await expect(logo).toHaveAttribute(
                "src",
                appearance === "secret" ? "/roschim-security-secret.png" : "/roschim-security.png",
            );
            await expect
                .poll(() =>
                    logo.evaluate(
                        (el: HTMLImageElement) => el.complete && el.naturalWidth === 1254,
                    ),
                )
                .toBe(true);
            await expect(article).toContainText("Шифрование самого YAML не реализовано.");
            await expect(article).toContainText("не полная изоляция файловой системы и сети");
            await expect(article.getByRole("heading")).toHaveCount(12);
            for (const width of [1440, 390]) {
                await page.setViewportSize({ width, height: 900 });
                await article.getByRole("heading").first().scrollIntoViewIfNeeded();
                await expect(tab).toBeVisible();
                const tabBox = (await tab.boundingBox())!;
                const listBox = (await dialog.getByRole("tablist").boundingBox())!;
                expect(tabBox.x).toBeGreaterThanOrEqual(listBox.x);
                expect(tabBox.x + tabBox.width).toBeLessThanOrEqual(listBox.x + listBox.width + 1);
                await expect
                    .poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
                    .toBeLessThanOrEqual(1);
                await page.screenshot({
                    path: info.outputPath(`security-${width}.png`),
                    animations: "disabled",
                });
                await article
                    .getByRole("heading", { name: "Что остаётся согласовать и усилить" })
                    .scrollIntoViewIfNeeded();
                await expect(
                    dialog.getByRole("button", { name: "Закрыть", exact: true }),
                ).toBeVisible();
            }
            await tab.focus();
            await page.keyboard.press("ArrowLeft");
            await expect(
                dialog.getByRole("tab", { name: "История релизов", exact: true }),
            ).toBeFocused();
            await page.keyboard.press("ArrowRight");
            await expect(tab).toBeFocused();
            await dialog.getByRole("button", { name: "Назад к инструкции", exact: true }).click();
            await expect(
                dialog.getByRole("button", { name: "Что нового", exact: true }),
            ).toBeFocused();
            await page.keyboard.press("Escape");
            await expect(dialog).toBeHidden();
            await expect(opener).toBeFocused();
            await expect(source).toHaveValue("Учебный черновик остаётся после чтения ИБ");
        });
