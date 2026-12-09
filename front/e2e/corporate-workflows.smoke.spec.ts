import { readFile, writeFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";

async function closeGuide(page: Page) {
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
}

test.beforeEach(async ({ page, context }) => {
    const entered = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(entered.status()).toBe(303);
    await page.goto("/");
    await closeGuide(page);
});

for (const kind of ["docx", "xlsx"] as const)
    test(`${kind}: review, help, actual exports and UI restoration preserve key semantics`, async ({
        page,
    }, info) => {
        test.setTimeout(90000);
        await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
        const source = await readFile(
            new URL(`./fixtures/review-attributes.${kind}`, import.meta.url),
        );
        await page.setInputFiles(`input[type=file][accept*=".${kind}"]`, {
            name: `synthetic.${kind}`,
            mimeType: "application/octet-stream",
            buffer: source,
        });
        await page.getByRole("button", { name: /Начать (анализ|проверку предложений)/ }).click();
        const active = page.locator(
            kind === "docx" ? ".review-card.is-selected" : ".xlsx-review__proposal.is-selected",
        );
        await active.getByRole("button", { name: "Принять", exact: true }).click();
        await active.getByRole("button", { name: "Отклонить", exact: true }).click();
        const stack = page.getByRole("button", { name: /Принятые предложения/ });
        await expect(stack).toContainText("1");
        await page.getByRole("button", { name: "Инструкция", exact: true }).click();
        await expect(page.getByRole("dialog")).toContainText("Три шага");
        await page.screenshot({ animations: "disabled", path: info.outputPath("instruction.png") });
        await page.getByRole("button", { name: "Что нового", exact: true }).click();
        await expect(page.getByRole("dialog")).toContainText("0.5.5");
        await page.screenshot({
            animations: "disabled",
            path: info.outputPath("release-history.png"),
        });
        await closeGuide(page);
        await expect(stack).toContainText("1");
        await page
            .getByRole("button", {
                name: kind === "docx" ? "Принять оставшиеся предложения" : "Принять все оставшиеся",
                exact: true,
            })
            .click();
        const docButton = page.getByRole("button", {
            name: new RegExp(`^Только ${kind.toUpperCase()}`),
        });
        await expect(docButton).toBeEnabled({ timeout: 30000 });
        const documentEvent = page.waitForEvent("download");
        await docButton.click();
        const masked = await readFile((await (await documentEvent).path())!);
        const keyEvent = page.waitForEvent("download");
        await page.getByRole("button", { name: /^Только ключи/ }).click();
        const keys = await readFile((await (await keyEvent).path())!);
        expect(keys.toString()).toMatch(/Физлица:/);
        expect(keys.toString()).toContain("Иванов Иван Иванович");
        expect(keys.toString()).not.toContain("corporate");
        const maskedZip = await JSZip.loadAsync(masked);
        const xmlNames =
            kind === "docx"
                ? ["word/document.xml"]
                : Object.keys(maskedZip.files).filter((n) =>
                      /^xl\/worksheets\/sheet\d+\.xml$/.test(n),
                  );
        const xml = (
            await Promise.all(xmlNames.map((n) => maskedZip.file(n)!.async("string")))
        ).join("");
        const maskedText = await page.evaluate(
            (xml) =>
                new DOMParser().parseFromString(xml, "application/xml").documentElement.textContent,
            xml,
        );
        expect(maskedText).not.toContain("Иванов Иван Иванович");
        expect(xml).toContain("112-233-445 95");
        const zipEvent = page.waitForEvent("download");
        await page.getByRole("button", { name: /ключи в ZIP/ }).click();
        const bundle = await JSZip.loadAsync(await readFile((await (await zipEvent).path())!));
        const yamlName = Object.keys(bundle.files).find((n) => n.endsWith(".yaml"))!;
        expect(await bundle.file(yamlName)!.async("string")).toBe(keys.toString());
        await writeFile(info.outputPath(`masked.${kind}`), masked);
        await writeFile(info.outputPath("keys.yaml"), keys);
        await page.screenshot({ animations: "disabled", path: info.outputPath("export.png") });
        await page.getByRole("button", { name: /Режим:/ }).focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).focus();
        await page.keyboard.press("Enter");
        await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
        await page.setInputFiles(`input[type=file][accept*=".${kind}"]`, {
            name: `masked.${kind}`,
            mimeType: "application/octet-stream",
            buffer: masked,
        });
        await page.getByRole("tab", { name: "Ключи демаскировки", exact: true }).click();
        await page.getByRole("textbox", { name: "Ключи демаскировки" }).fill(keys.toString());
        await page.getByRole("button", { name: "Восстановить данные", exact: true }).click();
        const download = page.getByRole("button", { name: "Скачать файл", exact: true });
        await expect(download).toBeEnabled({ timeout: 30000 });
        const restoredEvent = page.waitForEvent("download");
        await download.click();
        const restored = await readFile((await (await restoredEvent).path())!);
        const restoredZip = await JSZip.loadAsync(restored);
        const restoredXml = (
            await Promise.all(xmlNames.map((n) => restoredZip.file(n)!.async("string")))
        ).join("");
        const restoredText = await page.evaluate(
            (xml) =>
                new DOMParser().parseFromString(xml, "application/xml").documentElement.textContent,
            restoredXml,
        );
        expect(restoredText).toContain("Иванов Иван Иванович");
        expect(restoredXml).toContain("112-233-445 95");
        await writeFile(info.outputPath(`restored.${kind}`), restored);
        await page.screenshot({ animations: "disabled", path: info.outputPath("restoration.png") });
    });

for (const success of [false, true])
    test(`dictionary form uses a stub: ${success ? "success" : "error"}`, async ({
        page,
    }, info) => {
        await page.setInputFiles('input[type=file][accept*=".docx"]', {
            name: "synthetic.docx",
            mimeType: "application/octet-stream",
            buffer: await readFile(new URL("./fixtures/review-attributes.docx", import.meta.url)),
        });
        await page.getByRole("button", { name: /Начать (анализ|проверку предложений)/ }).click();
        await page.locator(".review-card--organization .review-card__select").click();
        await page.getByRole("button", { name: "Предложить в словарь", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Предложить правило администратору" });
        await dialog.getByRole("button", { name: "Правило для словаря" }).click();
        await page.getByRole("menuitemradio", { name: "Всегда маскировать", exact: true }).click();
        await dialog.getByLabel("Причина", { exact: true }).fill("Синтетическая проверка формы");
        await dialog.getByText("Я согласен отправить мои ФИО и email", { exact: false }).click();
        const send = dialog.getByRole("button", { name: "Отправить администратору", exact: true });
        await expect(send).toBeDisabled();
        await dialog.getByLabel("ФИО сотрудника", { exact: true }).fill("Иванов Иван Иванович");
        await dialog.getByLabel("Email", { exact: true }).fill("broken");
        await expect(send).toBeDisabled();
        await page.screenshot({
            animations: "disabled",
            path: info.outputPath("invalid-disabled.png"),
        });
        await dialog.getByLabel("Email", { exact: true }).fill("employee@example.test");
        let sent = 0;
        await page.route("**/api/exceptions/proposals", async (route) => {
            sent++;
            await route.fulfill({
                status: success ? 200 : 503,
                json: success
                    ? { ok: true, telegram_sent: true, email_sent: true }
                    : { error: "Не удалось передать запрос администратору." },
            });
        });
        await send.click();
        if (success)
            await expect(
                page
                    .getByRole("status")
                    .filter({ hasText: "Запрос передан администратору в Telegram и по почте." }),
            ).toBeVisible();
        else
            await expect(dialog.getByRole("alert")).toHaveText(
                "Не удалось передать запрос администратору.",
            );
        expect(sent).toBe(1);
        await page.screenshot({
            animations: "disabled",
            path: info.outputPath(success ? "notification.png" : "error.png"),
        });
    });

test("PDF scan: analysis, selected region, palette preservation, decisions and actual redacted export", async ({
    page,
}, info) => {
    test.setTimeout(150000);
    const source = process.env.PALETTE_SYNTHETIC_PDF;
    test.skip(!source, "Provide a local synthetic raster PDF");
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', source!);
    await page.getByRole("button", { name: /Начать (анализ|проверку PDF)/ }).click();
    const active = page.locator('[data-testid^="pdf-card-"].is-selected');
    await expect(active).toBeVisible({ timeout: 120000 });
    const before = (await active.textContent())!;
    await page.getByRole("tab", { name: "Корпоративная палитра" }).click();
    await expect(active).toHaveText(before);
    await expect
        .poll(() => active.evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe("rgb(243, 244, 246)");
    if (process.env.E2E_PALETTE === "default") {
        await page.getByRole("tab", { name: "Текущая палитра" }).click();
        await expect(active).toHaveText(before);
    }
    await page.screenshot({ animations: "disabled", path: info.outputPath("pdf-review.png") });
    await active.getByRole("button", { name: "Принять", exact: true }).click();
    if (await active.count())
        await active.getByRole("button", { name: "Отклонить", exact: true }).click();
    while (await active.count())
        await active.getByRole("button", { name: "Принять", exact: true }).click();
    await page.getByRole("button", { name: "Сформировать PDF", exact: true }).click();
    const download = page.getByRole("button", { name: "Скачать PDF", exact: true });
    await expect(download).toBeEnabled({ timeout: 30000 });
    const event = page.waitForEvent("download");
    await download.click();
    const bytes = await readFile((await (await event).path())!);
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    await writeFile(info.outputPath("redacted.pdf"), bytes);
    await page.screenshot({ animations: "disabled", path: info.outputPath("pdf-export.png") });
});

for (const kind of ["docx", "xlsx"] as const)
    test(`PDF conversion harness to ${kind} retains OCR draft across palette switch`, async ({
        page,
    }, info) => {
        test.setTimeout(150000);
        test.skip(!process.env.PALETTE_SYNTHETIC_PDF, "Provide synthetic scan");
        await page.goto("/pdf-to-docx");
        if (kind === "xlsx") await page.getByRole("button", { name: "Excel", exact: true }).click();
        await page.getByLabel("Скан PDF").setInputFiles(process.env.PALETTE_SYNTHETIC_PDF!);
        await page.getByRole("button", { name: /Распознать PDF|Начать анализ/ }).click();
        const acknowledgement = page.getByRole("checkbox", { name: /Сверил всю страницу/ });
        const analyze = page.getByRole("button", { name: "Начать анализ", exact: true });
        await expect(acknowledgement.or(analyze)).toBeVisible({ timeout: 30000 });
        if (await analyze.isVisible()) await analyze.click();
        await expect(acknowledgement).toBeEnabled({ timeout: 120000 });
        const cell = page.locator("[data-ocr-cell]").first();
        await cell.click();
        const draft = page.getByRole("textbox", { name: "Значение ячейки OCR" });
        const before = await draft.inputValue();
        await page.getByRole("tab", { name: "Текущая палитра" }).click();
        await expect(draft).toHaveValue(before);
        await page.getByRole("tab", { name: "Корпоративная палитра" }).click();
        await expect(draft).toHaveValue(before);
        if (process.env.E2E_PALETTE === "default") {
            await page.getByRole("tab", { name: "Текущая палитра" }).click();
            await expect(draft).toHaveValue(before);
        }
        await page.screenshot({
            animations: "disabled",
            path: info.outputPath("ocr-selection.png"),
        });
        await page
            .getByText(
                "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
                { exact: true },
            )
            .click();
        const event = page.waitForEvent("download");
        await page
            .getByRole("button", {
                name: `Создать ${kind === "docx" ? "Word" : "Excel"} и перейти к проверке маскировки`,
                exact: true,
            })
            .click();
        const bytes = await readFile((await (await event).path())!);
        const zip = await JSZip.loadAsync(bytes);
        expect(zip.file(kind === "docx" ? "word/document.xml" : "xl/workbook.xml")).not.toBeNull();
        await writeFile(info.outputPath(`recognized.${kind}`), bytes);
    });

test("PDF page-limit rejection explains the limit instead of a generic retry", async ({
    page,
}, info) => {
    const source = process.env.PALETTE_PAGE_LIMIT_PDF;
    test.skip(!source, "Provide a local synthetic 41-page PDF");
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', source!);
    await page.getByRole("button", { name: /Начать (анализ|проверку PDF)/ }).click();
    const error = page.getByRole("alert").filter({ hasText: "Допускается от 1 до 40 страниц PDF" });
    await expect(error).toBeVisible({ timeout: 30000 });
    await expect(error).toContainText("Разделите документ на части");
    await page.screenshot({ path: info.outputPath("page-limit.png"), animations: "disabled" });
});
