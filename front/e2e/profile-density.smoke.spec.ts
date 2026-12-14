import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

for (const viewport of [
    { width: 1920, height: 1080 },
    { width: 1366, height: 768 },
    { width: 390, height: 844 },
])
    for (const kind of ["docx", "xlsx", "pdf"] as const)
        test(`${kind}: profile controls fit ${viewport.width}x${viewport.height} without scrolling to continue`, async ({
            page,
            context,
        }, info) => {
            test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires temporary entry");
            await page.setViewportSize(viewport);
            const login = await context.request.post("/api/auth/temporary", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                maxRedirects: 0,
            });
            expect(login.status()).toBe(303);
            await page.goto("/");
            await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
            await page
                .getByRole("tab", {
                    name: kind === "docx" ? /Word/ : kind === "xlsx" ? /Excel/ : /PDF/,
                })
                .click();
            if (kind === "pdf") {
                await page
                    .getByRole("button", { name: "Распознать скан в Word или Excel" })
                    .click();
                await page.getByRole("tab", { name: "Excel + YAML", exact: true }).click();
            }
            const bytes =
                kind === "pdf"
                    ? await readFile(
                          process.env.PDF_PROFILE_FIXTURE ||
                              process.env.PDF_OCR_ATTRIBUTES_FILE ||
                              new URL("./fixtures/profile.pdf", import.meta.url),
                      )
                    : await readFile(
                          new URL(`./fixtures/review-attributes.${kind}`, import.meta.url),
                      );
            await page.setInputFiles(`input[type=file][accept*=".${kind}"]`, {
                name: `synthetic.${kind}`,
                mimeType: "application/octet-stream",
                buffer: bytes,
            });
            const screen = page.getByRole("region", { name: "Профиль маскирования", exact: true });
            await expect(
                page.getByRole("checkbox", { name: "Физлица", exact: true }),
            ).toBeVisible();
            const continueButton = page.getByRole("button", { name: "Начать анализ", exact: true });
            await expect(continueButton).toBeEnabled();
            const bounds = (await continueButton.boundingBox())!;
            expect(bounds.y).toBeGreaterThanOrEqual(0);
            expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
            expect(await screen.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
            if (viewport.width >= 1366)
                expect((await screen.boundingBox())!.width).toBeLessThanOrEqual(1152);
            await page.screenshot({ path: info.outputPath("profile.png"), fullPage: true });
        });
