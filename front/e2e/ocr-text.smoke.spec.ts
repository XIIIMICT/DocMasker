import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";

async function textMode(page: Page, name: string) {
    await page.getByRole("button", { name: "Режим исправления текста", exact: true }).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
}

for (const destination of ["Word", "Excel"] as const)
    test(`${destination}: local spelling edits only the draft; explicit acceptance persists and export keeps cell coordinates`, async ({
        page,
        context,
    }, info) => {
        test.setTimeout(180000);
        page.setDefaultTimeout(20000);
        test.skip(
            process.env.AUTH_ACCESS_MODE !== "temporary" ||
                !process.env.PDF_TO_DOCX_ACCEPTANCE_FILE,
            "Requires local test entry and synthetic scan",
        );
        const entry = await context.request.post("/api/auth/temporary", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            maxRedirects: 0,
        });
        expect(entry.status()).toBe(303);
        expect(new URL(entry.headers().location, process.env.AUTH_APP_ORIGIN).pathname).toBe("/");
        expect(entry.headers()["set-cookie"]).toBeTruthy();
        await page.setViewportSize({ width: 1920, height: 1080 });
        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await page.getByRole("tab", { name: /PDF/ }).click();
        await page.getByRole("button", { name: "Распознать скан в Word или Excel" }).click();
        await page.getByRole("tab", { name: `${destination} + YAML`, exact: true }).click();
        await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
            name: "synthetic.pdf",
            mimeType: "application/pdf",
            buffer: await readFile(process.env.PDF_TO_DOCX_ACCEPTANCE_FILE!),
        });
        const metadata = page.waitForResponse(
            (r) => r.ok() && /^\/api\/pdf-to-docx\/[^/]+$/.test(new URL(r.url()).pathname),
            { timeout: 120000 },
        );
        await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
        const review = await (await metadata).json();
        const cell = page.getByRole("button", { name: "Ячейка A1", exact: true });
        await expect(cell).toBeEnabled();
        await cell.click();
        const original = review.pages[0].blocks[0].text;
        await expect(cell).toHaveText(original);
        const source = page.getByLabel("Источник ячейки A1 на скане", { exact: true });
        await expect(source).toBeVisible();
        const coordinates = await source
            .locator("rect")
            .evaluate((el) => ["x", "y", "width", "height"].map((key) => el.getAttribute(key)));
        const field = page.getByRole("textbox", { name: "Значение ячейки OCR", exact: true });
        await expect(field).toHaveAttribute("spellcheck", "false");
        await expect(
            page.getByRole("button", { name: "Режим исправления текста", exact: true }),
        ).toContainText("автоматически");
        await expect(
            page.getByRole("button", { name: "Проверка орфографии", exact: true }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Заменить", exact: true }).click();
        const protectedText = "1 25O руб. НДС 2O% № А0-1250 КУЧУКСУЛЬФАТ";
        await field.fill("догов0р\n" + protectedText);
        await expect(field).toHaveValue("договор\n" + protectedText);
        await expect(
            page
                .getByRole("status")
                .filter({ hasText: "Опечатки исправлены автоматически в черновике" }),
        ).toBeVisible();
        await expect(cell).toHaveText(original);
        await expect(cell).toHaveAttribute("data-reviewed", "false");
        await expect(
            page.getByRole("button", { name: "Принять все на странице", exact: true }),
        ).toBeDisabled();
        await page.getByRole("button", { name: "Отменить", exact: true }).click();
        await expect(field).toHaveValue(original);
        await textMode(page, "Без проверки");
        await expect(
            page.getByRole("button", { name: "Проверка орфографии", exact: true }),
        ).toHaveCount(0);
        await textMode(page, "Только подсказки");
        await page.getByRole("button", { name: "Заменить", exact: true }).click();
        const report = page.waitForResponse(
            async (r) =>
                new URL(r.url()).pathname === "/api/pdf-to-docx/spelling" &&
                r.ok() &&
                r.request().postDataJSON().text === "📎 Колнчество; Колнчество 1250",
        );
        await field.fill("📎 Колнчество; Колнчество 1250");
        expect((await (await report).json()).issues).toHaveLength(2);
        await expect(
            page.getByRole("status").filter({ hasText: "Найдено предложений: 2" }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Проверка орфографии", exact: true }).click();
        await page.screenshot({
            path: info.outputPath("spelling-suggestions-desktop.png"),
            fullPage: true,
            animations: "disabled",
        });
        await page
            .getByRole("button", { name: "Заменить на «Количество»", exact: true })
            .first()
            .click();
        await expect(field).toHaveValue("📎 Количество; Колнчество 1250");
        await expect(cell).toHaveText(original);
        await expect(cell).toHaveAttribute("data-reviewed", "false");
        await expect(
            page.getByRole("button", { name: "Принять все на странице", exact: true }),
        ).toBeDisabled();
        await expect(page.getByRole("checkbox")).toBeDisabled();
        await page.getByRole("button", { name: "Отменить", exact: true }).click();
        await expect(field).toHaveValue(original);
        await page.getByRole("button", { name: "Заменить", exact: true }).click();
        const obvious = page.waitForResponse(
            (r) =>
                new URL(r.url()).pathname === "/api/pdf-to-docx/spelling" &&
                r.ok() &&
                r.request().postDataJSON().text === "догов0р",
        );
        await field.fill("догов0р");
        await obvious;
        await page.getByRole("button", { name: "Проверка орфографии", exact: true }).click();
        await page.getByRole("button", { name: "Применить очевидные", exact: true }).click();
        await expect(field).toHaveValue("догов0р");
        await expect(page.getByText("догов0р → договор", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Подставить исправления", exact: true }).click();
        await expect(field).toHaveValue("договор");
        await expect(cell).toHaveText(original);
        await page.getByRole("button", { name: "Отменить", exact: true }).click();
        await page.getByRole("button", { name: "Заменить", exact: true }).click();
        await field.fill("догов0р");
        await page.getByRole("button", { name: "Принять", exact: true }).click();
        await cell.click();
        await textMode(page, "Автоматически");
        await expect(field).toHaveValue("договор");
        await page
            .getByRole("button", {
                name: destination === "Excel" ? "Отменить автоисправления" : "Отменить",
                exact: true,
            })
            .click();
        await expect(field).toHaveValue("догов0р");
        // A fresh server response after cancellation must not reapply the cancelled edit.
        await page.waitForTimeout(650);
        await expect(field).toHaveValue("догов0р");
        await textMode(page, "Только подсказки");
        await textMode(page, "Автоматически");
        await expect(field).toHaveValue("договор");
        await page.screenshot({
            path: info.outputPath("automatic-text-draft.png"),
            fullPage: true,
        });
        await page.getByRole("button", { name: "Принять", exact: true }).click();
        await expect(cell).toHaveAttribute("data-reviewed", "true");
        await expect(cell).toHaveAttribute("aria-pressed", "false");
        await cell.click();
        await expect(field).toHaveValue("договор");
        expect(
            await source
                .locator("rect")
                .evaluate((el) => ["x", "y", "width", "height"].map((key) => el.getAttribute(key))),
        ).toEqual(coordinates);
        await expect(page.getByLabel("Исходный OCR ячейки")).toContainText(original);
        // A spelling-service failure is advisory and never blocks ordinary cell review.
        await page.route("**/api/pdf-to-docx/spelling", (route) =>
            route.fulfill({
                status: 503,
                contentType: "application/json",
                body: JSON.stringify({
                    code: "spelling_unavailable",
                    detail: "Проверка недоступна.",
                    request_id: "synthetic",
                }),
            }),
        );
        await textMode(page, "Без проверки");
        await textMode(page, "Только подсказки");
        await page.getByRole("button", { name: "Проверка орфографии", exact: true }).click();
        await expect(
            page.getByText("Проверка орфографии недоступна. Можно продолжить проверку по скану.", {
                exact: true,
            }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByText("Орфография ячейки", { exact: true })).not.toBeVisible();
        await expect(page.getByRole("button", { name: "Принять", exact: true })).toBeEnabled();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("tab", { name: "Тёмная", exact: true }).click();
        await page.getByRole("button", { name: "Проверка орфографии", exact: true }).click();
        await expect(page.getByText("Орфография ячейки", { exact: true })).toBeVisible();
        await page.screenshot({
            path: info.outputPath("spelling-phone-dark.png"),
            fullPage: true,
            animations: "disabled",
        });
        await page.keyboard.press("Escape");
        await expect(page.getByText("Орфография ячейки", { exact: true })).not.toBeVisible();
        expect(
            (await page.getByLabel("Распознанный лист страницы 1", { exact: true }).boundingBox())!
                .height,
        ).toBeGreaterThan(90);
        for (const width of [1725, 1366, 390]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
            for (const name of ["Принять", "Принять все на странице", "Режим исправления текста"]) {
                const action = page.getByRole("button", { name, exact: true });
                await expect(action).toBeVisible();
                const bounds = (await action.boundingBox())!;
                expect(bounds.x).toBeGreaterThanOrEqual(0);
                expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
            }
        }
        await page.setViewportSize({ width: 1725, height: 900 });
        await textMode(page, "Без проверки");
        const bulk = page.getByRole("button", { name: "Принять все на странице", exact: true });
        const single = page.getByRole("button", { name: "Принять", exact: true });
        expect(
            Math.abs((await bulk.boundingBox())!.y - (await single.boundingBox())!.y),
        ).toBeLessThan(3);
        await bulk.click();
        await expect(
            page
                .getByRole("status")
                .filter({ hasText: "Ячейки проверены. Подтвердите сверку всей страницы ниже." }),
        ).toBeVisible();
        await expect(single).toBeDisabled();
        await expect(bulk).toBeDisabled();
        await expect(page.locator("[data-ocr-cell][data-reviewed=false]")).toHaveCount(0);
        await page.screenshot({ path: info.outputPath("bulk-review-visible.png"), fullPage: true });
        await page
            .getByText(
                "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
                { exact: true },
            )
            .click();
        await page.screenshot({ path: info.outputPath("source-cell-linked.png"), fullPage: true });
        const extension = destination === "Word" ? "docx" : "xlsx";
        const output = page.waitForResponse(
            (r) =>
                r.request().method() === "POST" &&
                new URL(r.url()).pathname.endsWith(`/${extension}`),
            { timeout: 60000 },
        );
        await page
            .getByRole("button", {
                name: `Создать ${destination} и перейти к проверке маскировки`,
                exact: true,
            })
            .click();
        const response = await output;
        expect(response.ok()).toBe(true);
        let bytes = await response.body();
        if (extension === "xlsx")
            bytes = await (
                await JSZip.loadAsync(bytes)
            )
                .file("recognized.xlsx")!
                .async("nodebuffer");
        await writeFile(info.outputPath(`recognized.${extension}`), bytes);
        await writeFile(info.outputPath("source-review.json"), JSON.stringify(review));
        await expect(
            page.getByRole("heading", { name: "Профиль маскирования", exact: true }),
        ).not.toBeVisible();
        await expect(
            page.getByLabel(
                destination === "Word" ? "Рецензирование маскировки DOCX" : "Проверка Excel",
                { exact: true },
            ),
        ).toBeVisible();
    });

for (const failure of ["session", "upstream"] as const)
    test(`PDF start ${failure}: clear error and retry preserve the original file`, async ({
        page,
        context,
    }) => {
        test.setTimeout(180000);
        test.skip(
            process.env.AUTH_ACCESS_MODE !== "temporary" ||
                !process.env.PDF_TO_DOCX_ACCEPTANCE_FILE,
            "Requires local entry and synthetic scan",
        );
        const entry = await context.request.post("/api/auth/temporary", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            maxRedirects: 0,
        });
        expect(entry.status()).toBe(303);
        expect(new URL(entry.headers().location, process.env.AUTH_APP_ORIGIN).pathname).toBe("/");
        expect(entry.headers()["set-cookie"]).toBeTruthy();
        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await page.getByRole("tab", { name: /PDF/ }).click();
        await page.getByRole("button", { name: "Распознать скан в Word или Excel" }).click();
        await page.getByRole("tab", { name: "Excel + YAML", exact: true }).click();
        const source = await readFile(process.env.PDF_TO_DOCX_ACCEPTANCE_FILE!);
        await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
            name: "synthetic.pdf",
            mimeType: "application/pdf",
            buffer: source,
        });
        let attempts = 0;
        await page.route(/\/api\/pdf-to-docx$/, async (route) => {
            if (route.request().method() !== "POST" || ++attempts > 1) return route.continue();
            if (failure === "upstream")
                return route.fulfill({
                    status: 503,
                    contentType: "application/json",
                    body: JSON.stringify({
                        detail: "synthetic private input",
                        request_id: "12345678-1234-4234-8234-123456789abc",
                    }),
                });
            const headers = { ...route.request().headers() };
            delete headers.cookie;
            await context.clearCookies();
            await route.continue({ headers });
        });
        await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
        const alert = page
            .getByRole("alert")
            .filter({ hasText: failure === "session" ? "HTTP 401" : "HTTP 503" });
        await expect(alert).toBeVisible();
        await expect(alert).not.toContainText("Проверьте PDF");
        await expect(alert).not.toContainText("synthetic private input");
        await expect(
            page.getByRole("button", { name: "Распознать PDF", exact: true }),
        ).toBeEnabled();
        if (failure === "session") {
            const popupEvent = context.waitForEvent("page");
            await page.getByRole("button", { name: "Войти заново", exact: true }).click();
            const popup = await popupEvent;
            await popup.getByRole("button", { name: "Войти", exact: true }).click();
            await popup.waitForURL(process.env.E2E_BASE_URL! + "/");
            await popup.close();
        }
        const metadata = page.waitForResponse(
            (r) => r.ok() && /^\/api\/pdf-to-docx\/[^/]+$/.test(new URL(r.url()).pathname),
            { timeout: 120000 },
        );
        await page.getByRole("button", { name: "Распознать PDF", exact: true }).click();
        const result = await (await metadata).json();
        expect(result.source_sha256).toBe(createHash("sha256").update(source).digest("hex"));
        expect(result.pages).toHaveLength(1);
        expect(attempts).toBe(2);
        await expect(page.getByRole("button", { name: "Заменить", exact: true })).toBeEnabled();
    });

test("PDF to Excel: automatic page rules correct unselected cells, undo remains local, generated XLSX is readable", async ({
    page,
    context,
}, info) => {
    test.setTimeout(180000);
    page.setDefaultTimeout(20000);
    await page.setViewportSize({ width: 1920, height: 1080 });
    test.skip(
        process.env.AUTH_ACCESS_MODE !== "temporary" || !process.env.PDF_TO_DOCX_ACCEPTANCE_FILE,
        "Requires local synthetic scan",
    );
    const entry = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(entry.status()).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.getByRole("button", { name: "Распознать скан в Word или Excel" }).click();
    await page.getByRole("tab", { name: "Excel + YAML", exact: true }).click();
    // Controlled OCR lexemes isolate page automation; actual server conversion/export stay real.
    await page.route(/\/api\/pdf-to-docx\/[a-f0-9-]{36}$/, async (route) => {
        const response = await route.fetch();
        const review = await response.json();
        review.pages[0].blocks[0].text = "догов0р";
        review.pages[0].blocks[1].text = "догов0р";
        await route.fulfill({ response, json: review });
    });
    await page.setInputFiles(
        'input[accept=".pdf,application/pdf"]',
        process.env.PDF_TO_DOCX_ACCEPTANCE_FILE!,
    );
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    const a = page.getByRole("button", { name: "Ячейка A1", exact: true });
    const b = page.getByRole("button", { name: "Ячейка A2", exact: true });
    await expect(a).toHaveText("договор", { timeout: 120000 });
    await expect(b).toHaveText("договор");
    await expect(a).toHaveAttribute("data-reviewed", "false");
    await expect(b).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("button", { name: "Отменить автоисправления", exact: true }).click();
    await expect(a).toHaveText("догов0р");
    await expect(b).toHaveText("догов0р");
    await page.waitForTimeout(650);
    await expect(a).toHaveText("догов0р");
    await textMode(page, "Только подсказки");
    await textMode(page, "Автоматически");
    await expect(a).toHaveText("договор");
    await expect(b).toHaveText("договор");
    await page.screenshot({ path: info.outputPath("automatic-whole-page.png"), fullPage: true });
    await page.getByRole("button", { name: "Принять все на странице", exact: true }).click();
    await expect(a).toHaveAttribute("data-reviewed", "true");
    await page
        .getByText(
            "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
            { exact: true },
        )
        .click();
    await expect(page.getByRole("checkbox")).toBeChecked();
    await expect(
        page.getByRole("button", {
            name: "Создать Excel и перейти к проверке маскировки",
            exact: true,
        }),
    ).toBeEnabled();
    const exported = page.waitForResponse(
        (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/xlsx"),
    );
    await page
        .getByRole("button", { name: "Создать Excel и перейти к проверке маскировки", exact: true })
        .click();
    const response = await exported;
    expect(response.ok()).toBe(true);
    const outer = await JSZip.loadAsync(await response.body());
    const bytes = await outer.file("recognized.xlsx")!.async("nodebuffer");
    await writeFile(info.outputPath("automatic-corrected.xlsx"), bytes);
    const workbook = await JSZip.loadAsync(bytes);
    const sheet = await workbook.file("xl/worksheets/sheet1.xml")!.async("string");
    const values: Record<string, { text: string | null; type: string | null }> =
        await page.evaluate((xml) => {
            const document = new DOMParser().parseFromString(xml, "application/xml");
            return Object.fromEntries(
                [...document.querySelectorAll("c")].map((cell) => [
                    cell.getAttribute("r"),
                    { text: cell.textContent, type: cell.getAttribute("t") },
                ]),
            );
        }, sheet);
    expect(values.A1).toEqual({ text: "договор", type: "inlineStr" });
    expect(values.A2).toEqual({ text: "договор", type: "inlineStr" });
    expect(values.B7).toEqual({ text: "1250", type: "inlineStr" });
    expect(values.A3.text).toContain("НДС 20%");
    expect(Object.values(values).some((cell) => cell.text?.includes("догов0р"))).toBe(false);
});
