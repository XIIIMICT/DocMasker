import { expect, test } from "@playwright/test";

for (const appearance of ["default", "corporate", "secret"]) {
    test(`upload contour, nested drop, reduced motion and responsive entries in ${appearance}`, async ({
        context,
        page,
    }, info) => {
        test.setTimeout(30000);
        expect(
            (
                await context.request.post("/api/auth/temporary", {
                    headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                    maxRedirects: 0,
                })
            ).status(),
        ).toBe(303);
        await page.addInitScript((appearance) => {
            localStorage.setItem(
                "kashtanka.palette",
                appearance === "default" ? "default" : "corporate",
            );
            localStorage.setItem(
                "kashtanka.secret-presentation",
                appearance === "secret" ? "on" : "off",
            );
        }, appearance);
        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        const zone = page.locator(".upload-dropzone").filter({ visible: true }).first();
        const confirm = page.getByRole("button", { name: "Подтвердить профиль", exact: true });
        await expect(zone.or(confirm)).toBeVisible();
        if (await confirm.isVisible()) {
            await page.getByRole("radiogroup").getByText("Базовый", { exact: true }).click();
            await confirm.click();
        }
        await expect(zone).toBeVisible();
        await expect
            .poll(() => zone.evaluate((el) => getComputedStyle(el, "::before").animationName))
            .toBe("upload-outline-pulse");
        await expect
            .poll(() =>
                zone
                    .locator(".upload-dropzone__title")
                    .evaluate((el) => getComputedStyle(el).opacity),
            )
            .toBe("1");
        await page.emulateMedia({ reducedMotion: "reduce" });
        await expect
            .poll(() => zone.evaluate((el) => getComputedStyle(el, "::before").animationName))
            .toBe("none");
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.evaluate(() =>
            document.documentElement.setAttribute("data-reduce-motion", "true"),
        );
        await expect
            .poll(() => zone.evaluate((el) => getComputedStyle(el, "::before").animationName))
            .toBe("none");
        await page.evaluate(() => document.documentElement.removeAttribute("data-reduce-motion"));
        for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: 900 });
            await expect(
                page.getByRole("button", { name: "Выбрать файл", exact: true }),
            ).toBeVisible();
            await expect
                .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
                .toBe(true);
            await page.screenshot({ path: info.outputPath(`mask-${width}.png`), fullPage: true });
        }
        const transfer = await page.evaluateHandle(() => {
            const data = new DataTransfer();
            data.items.add(new File(["Учебный текст"], "sample.txt", { type: "text/plain" }));
            return data;
        });
        const chooser = page.waitForEvent("filechooser");
        await zone.getByRole("button", { name: "Выбрать файл", exact: true }).focus();
        await page.keyboard.press("Enter");
        const selection = await chooser;
        expect(selection.isMultiple()).toBe(false);
        await selection.setFiles([]);
        await zone
            .locator(".upload-dropzone__icon")
            .dispatchEvent("dragenter", { dataTransfer: transfer });
        await zone
            .locator(".upload-dropzone__icon")
            .dispatchEvent("dragover", { dataTransfer: transfer });
        await expect(zone).toHaveAttribute("data-dragging", "true");
        await expect
            .poll(() => zone.evaluate((el) => getComputedStyle(el).borderTopStyle))
            .toBe("solid");
        await page.screenshot({ path: info.outputPath("drag-active-390.png"), fullPage: true });
        await zone
            .locator(".upload-dropzone__icon")
            .dispatchEvent("drop", { dataTransfer: transfer });
        await expect(
            page.getByRole("textbox", { name: "Данные для маскировки", exact: true }),
        ).toHaveValue("Учебный текст");
        await expect(zone).toHaveAttribute("data-dragging", "false");
        await expect
            .poll(() => zone.evaluate((el) => getComputedStyle(el, "::before").animationName))
            .toBe("none");
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole("button", { name: /(?:Режим: )?Маскировка/ }).click();
        await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
        await expect(page.getByRole("menuitemradio")).toHaveCount(0);
        await page.setViewportSize({ width: 390, height: 900 });
        await expect(zone).toContainText("ZIP с одной или несколькими парами");
        await expect(
            page.getByRole("button", { name: "Документ и YAML или ZIP-комплект", exact: true }),
        ).toBeVisible();
        await page.screenshot({ path: info.outputPath("recovery-390.png"), fullPage: true });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole("button", { name: /(?:Режим: )?Демаскировка/ }).click();
        await page.getByRole("menuitemradio", { name: "Маскировка", exact: true }).click();
        await page.getByRole("tab", { name: /PDF · скан/ }).click();
        const openConversion = page.getByRole("button", {
            name: "Распознать скан в Word или Excel",
        });
        await expect(openConversion).toBeVisible();
        await expect(page.getByRole("tab", { name: "Word + YAML" })).toHaveCount(0);
        await expect(page.getByRole("tab", { name: "Excel + YAML" })).toHaveCount(0);
        const pdfTransfer = await page.evaluateHandle(() => {
            const data = new DataTransfer();
            data.items.add(
                new File(["%PDF-1.7\nSynthetic UI fixture\n%%EOF"], "sample.pdf", {
                    type: "application/pdf",
                }),
            );
            return data;
        });
        for (const name of ["PDF", "Word + YAML", "Excel + YAML"]) {
            if (name === "Word + YAML") await openConversion.click();
            if (name !== "PDF") await page.getByRole("tab", { name, exact: true }).click();
            await expect(zone).toContainText("до 25 МиБ и 40 страниц");
            await expect(
                zone.getByRole("button", { name: "Выбрать PDF", exact: true }),
            ).toBeEnabled();
            await zone
                .locator(".upload-dropzone__icon")
                .dispatchEvent("dragover", { dataTransfer: pdfTransfer });
            await expect(zone).toHaveAttribute("data-dragging", "true");
            await expect(zone).toContainText("Отпустите файлы здесь");
            await zone.dispatchEvent("dragleave", {
                dataTransfer: pdfTransfer,
                relatedTarget: null,
            });
            await expect(zone).toHaveAttribute("data-dragging", "false");
        }
        await page.getByRole("button", { name: "Вернуться к маскировке PDF" }).click();
        await expect(page.getByRole("tab", { name: "Excel + YAML" })).toHaveCount(0);
        await expect(
            page.getByRole("heading", { name: "Замаскировать и сохранить PDF" }),
        ).toBeVisible();
        await page.getByRole("tab", { name: "Тёмная", exact: true }).click();
        await page.setViewportSize({ width: 390, height: 900 });
        await expect
            .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
            .toBe(true);
        await page.screenshot({ path: info.outputPath("pdf-dark-390.png"), fullPage: true });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.screenshot({ path: info.outputPath("pdf-dark-1440.png"), fullPage: true });
        await zone
            .locator(".upload-dropzone__icon")
            .dispatchEvent("drop", { dataTransfer: pdfTransfer });
        await expect(
            page.getByRole("heading", { name: "Профиль маскирования", exact: true }),
        ).toBeVisible();
    });
}
