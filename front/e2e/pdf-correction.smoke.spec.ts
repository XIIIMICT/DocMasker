import { readFile, writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

test.beforeEach(async ({ page, context }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires temporary entry");
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(303);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.getByRole("button", { name: "Распознать скан в Word или Excel" }).click();
    await page.getByRole("tab", { name: "Excel + YAML", exact: true }).click();
});

async function upload(page: import("@playwright/test").Page, path: string) {
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "scan.pdf",
        mimeType: "application/pdf",
        buffer: await readFile(path),
    });
    const metadata = page.waitForResponse(
        (r) => r.ok() && /^\/api\/pdf-to-docx\/[^/]+$/.test(new URL(r.url()).pathname),
        { timeout: 120000 },
    );
    let response: import("@playwright/test").Response | undefined;
    for (let attempt = 0; attempt < 30; attempt++) {
        const submitted = page.waitForResponse(
            (r) =>
                r.request().method() === "POST" && new URL(r.url()).pathname === "/api/pdf-to-docx",
        );
        await page
            .getByRole("button", {
                name: attempt ? "Распознать PDF" : "Начать анализ",
                exact: true,
            })
            .click();
        response = await submitted;
        if (response.status() !== 429) break;
        await page.waitForTimeout(1000);
    }
    expect(response?.status()).toBe(202);
    return (await metadata).json();
}

test("stepped monetary heading: actual downloaded Excel keeps quantity, price, VAT and total in different cells", async ({
    page,
}, info) => {
    test.setTimeout(180000);
    test.skip(!process.env.PDF_OCR_STEPPED_FILE, "Set the synthetic stepped-header estimate");
    const review = await upload(page, process.env.PDF_OCR_STEPPED_FILE!);
    const blocks = review.pages[0].blocks;
    const index = blocks.findIndex((block: any) => block.kind === "table");
    expect(index).toBeGreaterThanOrEqual(0);
    const table = blocks[index];
    expect(table.rows[0]).toHaveLength(6);
    expect(table.absent_cells).toEqual([
        [0, 0],
        [0, 1],
    ]);
    expect(table.rows[2][1]).toBe("20");
    expect(table.rows[2][2].replace(/\s/g, "")).toBe("1250,00");
    expect(table.rows[2][4]).toBe("250,00");
    expect(table.rows[2][5].replace(/\s/g, "")).toBe("1500,00");
    const offset = blocks
        .slice(0, index)
        .reduce(
            (sum: number, block: any) => sum + (block.kind === "table" ? block.rows.length + 1 : 1),
            0,
        );
    const address = `C${offset + 3}`;
    await page.getByRole("button", { name: `Ячейка ${address}`, exact: true }).click();
    const region = page
        .getByLabel(`Источник ячейки ${address} на скане`, { exact: true })
        .locator("rect");
    const expected = table.source_cells.find(
        (cell: any) => cell.row === 2 && cell.column === 2,
    ).box;
    await expect(region).toHaveAttribute("x", String(expected[0]));
    await expect(region).toHaveAttribute("y", String(expected[1]));
    await page.screenshot({ path: info.outputPath("stepped-price-source.png"), fullPage: true });
    await page.getByRole("button", { name: "Принять все на странице", exact: true }).click();
    await page
        .getByText(
            "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
            { exact: true },
        )
        .click();
    const exported = page.waitForResponse(
        (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/xlsx"),
    );
    await page
        .getByRole("button", { name: "Создать Excel и перейти к проверке маскировки", exact: true })
        .click();
    const response = await exported;
    expect(response.ok()).toBe(true);
    const zip = await JSZip.loadAsync(await response.body());
    await writeFile(
        info.outputPath("recognized.xlsx"),
        await zip.file("recognized.xlsx")!.async("nodebuffer"),
    );
    await writeFile(info.outputPath("review.json"), JSON.stringify(review));
});

test("OCR cells: replace, cancel and accept preserve the generated Excel address and text", async ({
    page,
}, info) => {
    test.setTimeout(180000);
    test.skip(!process.env.PDF_TO_DOCX_ACCEPTANCE_FILE, "Set synthetic table scan");
    let failRaster = true;
    await page.route(/\/api\/pdf-to-docx\/[^/]+\/pages\/1(?:\?|$)/, (route) =>
        failRaster ? route.abort("failed") : route.continue(),
    );
    const review = await upload(page, process.env.PDF_TO_DOCX_ACCEPTANCE_FILE!);
    await expect(
        page.getByText("Скан страницы не загрузился. Подтверждение недоступно.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("checkbox")).toBeDisabled();
    await expect(page.getByRole("button", { name: "Заменить", exact: true })).toBeEnabled();
    failRaster = false;
    await page.getByRole("button", { name: "Повторить загрузку скана", exact: true }).click();
    await expect(page.getByRole("checkbox")).toBeEnabled();
    const blocks = review.pages[0].blocks;
    const blockIndex = blocks.findIndex((b: any) => b.kind === "table" && b.rows.length > 1);
    expect(blockIndex).toBeGreaterThanOrEqual(0);
    const previousRows = blocks
        .slice(0, blockIndex)
        .reduce((n: number, b: any) => n + (b.kind === "table" ? b.rows.length + 1 : 1), 0);
    const address = `A${previousRows + 2}`;
    const original = blocks[blockIndex].rows[1][0];
    const cell = page.getByRole("button", { name: `Ячейка ${address}`, exact: true });
    await expect(cell).toBeEnabled({ timeout: 30000 });
    const scan = page.getByLabel("Исходный скан", { exact: true });
    const divider = page.getByRole("separator", { name: "Ширина скана и редактора" });
    const initialScan = (await scan.boundingBox())!;
    expect(initialScan.height).toBeGreaterThan(450);
    expect((await page.getByTestId("ocr-page-confirmation").boundingBox())!.height).toBeLessThan(
        150,
    );
    await divider.focus();
    await divider.press("ArrowRight");
    await expect(divider).toHaveAttribute("aria-valuenow", "42");
    expect((await scan.boundingBox())!.width).toBeGreaterThan(initialScan.width);
    const handle = (await divider.boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 100);
    await page.mouse.down();
    await page.mouse.move(handle.x + 150, handle.y + 100, { steps: 10 });
    await page.mouse.up();
    expect(Number(await divider.getAttribute("aria-valuenow"))).toBeGreaterThan(45);
    await divider.press("Home");
    await expect(divider).toHaveAttribute("aria-valuenow", "30");
    await divider.press("End");
    await expect(divider).toHaveAttribute("aria-valuenow", "70");
    await divider.press("Home");
    await cell.click();
    const value = page.getByRole("textbox", { name: "Значение ячейки OCR", exact: true });
    await expect(value).toHaveValue(original);
    await page.getByRole("button", { name: "Заменить", exact: true }).click();
    await value.fill("0017");
    const output = page.getByRole("button", {
        name: "Создать Excel и перейти к проверке маскировки",
        exact: true,
    });
    await expect(output).toBeDisabled();
    await page.getByRole("button", { name: "Отменить", exact: true }).click();
    await expect(value).toHaveValue(original);
    await expect(cell).toHaveText(original);
    await page.getByRole("button", { name: "Заменить", exact: true }).click();
    await value.fill("0017");
    await page.getByRole("button", { name: "Принять", exact: true }).click();
    await expect(cell).toHaveText("0017");
    await expect(cell).toHaveAttribute("data-reviewed", "true");
    await expect(cell).toHaveAttribute("aria-pressed", "false");
    await expect(
        page.getByRole("button", { name: `Ячейка B${previousRows + 2}`, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await cell.click();
    await page
        .getByText(
            "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
            { exact: true },
        )
        .click();
    await expect(output).toBeEnabled();
    const bounds = (await output.boundingBox())!;
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(1080);
    await page.screenshot({ path: info.outputPath("correction.png"), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 768 });
    expect(
        (await page.getByLabel("Распознанный лист страницы 1", { exact: true }).boundingBox())!
            .height,
    ).toBeGreaterThan(160);
    expect(
        (await output.boundingBox())!.y + (await output.boundingBox())!.height,
    ).toBeLessThanOrEqual(768);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("tab", { name: "Тёмная", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(value).toHaveValue("0017");
    const mobileBounds = (await output.boundingBox())!;
    expect(mobileBounds.y + mobileBounds.height).toBeLessThanOrEqual(844);
    const gridBounds = (await page
        .getByLabel("Распознанный лист страницы 1", { exact: true })
        .boundingBox())!;
    expect(gridBounds.height).toBeGreaterThan(90);
    await page.screenshot({ path: info.outputPath("correction-phone-dark.png"), fullPage: true });
    await page.getByRole("button", { name: "Скан", exact: true }).click();
    await expect(page.getByAltText("Скан страницы 1", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Ячейки", exact: true }).click();
    await expect(value).toHaveValue("0017");
    await page.setViewportSize({ width: 1920, height: 1080 });
    const response = page.waitForResponse(
        (r) =>
            r.request().method() === "POST" &&
            /\/api\/pdf-to-docx\/[^/]+\/xlsx$/.test(new URL(r.url()).pathname),
    );
    await output.click();
    const result = await response;
    expect(result.ok()).toBe(true);
    const zip = await JSZip.loadAsync(await result.body());
    await writeFile(
        info.outputPath("recognized.xlsx"),
        await zip.file("recognized.xlsx")!.async("nodebuffer"),
    );
    await writeFile(
        info.outputPath("expected.json"),
        JSON.stringify({ sheet: "Страница 1", address, value: "0017" }),
    );
    await expect(
        page.getByRole("heading", { name: "Профиль маскирования", exact: true }),
    ).toBeVisible();
});

for (const destination of ["Word", "Excel"] as const)
    test(`${destination}: accept advances through OCR cells, bulk action stays page-local and progress survives navigation`, async ({
        page,
    }, info) => {
        test.setTimeout(240000);
        page.setDefaultTimeout(20000);
        test.skip(!process.env.PDF_OCR_TWO_PAGE_FILE, "Set a synthetic two-page scan");
        if (destination === "Word")
            await page.getByRole("tab", { name: "Word + YAML", exact: true }).click();
        const review = await upload(page, process.env.PDF_OCR_TWO_PAGE_FILE!);
        expect(review.pages).toHaveLength(2);
        const firstPage = review.pages[0];
        const index = firstPage.blocks.findIndex((block: any) => block.kind === "table");
        const before = firstPage.blocks
            .slice(0, index)
            .reduce(
                (sum: number, block: any) =>
                    sum + (block.kind === "table" ? block.rows.length + 1 : 1),
                0,
            );
        const first = page.getByRole("button", { name: `Ячейка A${before + 1}`, exact: true });
        const second = page.getByRole("button", { name: `Ячейка B${before + 1}`, exact: true });
        const third = page.getByRole("button", { name: `Ячейка A${before + 2}`, exact: true });
        await expect(first).toHaveAttribute("aria-pressed", "true");
        const accept = page.getByRole("button", { name: "Принять", exact: true });
        await accept.click();
        await expect(first).toHaveAttribute("data-reviewed", "true");
        await expect(second).toHaveAttribute("aria-pressed", "true");
        await accept.click();
        await expect(second).toHaveAttribute("data-reviewed", "true");
        await expect(third).toHaveAttribute("aria-pressed", "true");
        const original = firstPage.blocks[index].rows[1][0];
        const value = page.getByRole("textbox", { name: "Значение ячейки OCR", exact: true });
        await expect(value).toHaveValue(original);
        await page.getByRole("button", { name: "Заменить", exact: true }).click();
        await value.fill("0009");
        const bulk = page.getByRole("button", { name: "Принять все на странице", exact: true });
        await expect(bulk).toBeDisabled();
        await page.getByRole("button", { name: "Отменить", exact: true }).click();
        await expect(value).toHaveValue(original);
        await expect(third).toHaveAttribute("data-reviewed", "false");
        await bulk.click();
        const count = page.getByRole("status").filter({ hasText: /^Проверено ячеек:/ });
        const completed = await count.textContent();
        const match = completed!.match(/(\d+) \/ (\d+)/)!;
        expect(Number(match[1])).toBe(Number(match[2]));
        await expect(bulk).toBeDisabled();
        const acknowledgement = page.getByRole("checkbox");
        await expect(acknowledgement).not.toBeChecked();
        await expect(acknowledgement).toBeEnabled({ timeout: 30000 });
        await page
            .getByText(
                "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
                { exact: true },
            )
            .click();
        await page.getByRole("button", { name: "Следующая", exact: true }).click();
        await expect(count).toContainText("Проверено ячеек: 0 /");
        await expect(acknowledgement).not.toBeChecked();
        await page.getByRole("button", { name: "Предыдущая", exact: true }).click();
        await expect(count).toHaveText(completed!);
        await expect(acknowledgement).toBeChecked();
        await page.getByRole("button", { name: "Следующая", exact: true }).click();
        await bulk.click();
        await expect(acknowledgement).not.toBeChecked();
        const output = page.getByRole("button", {
            name: `Создать ${destination} и перейти к проверке маскировки`,
            exact: true,
        });
        await expect(output).toBeDisabled();
        await expect(acknowledgement).toBeEnabled({ timeout: 30000 });
        await page
            .getByText(
                "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
                { exact: true },
            )
            .click();
        await expect(output).toBeEnabled();
        await page.screenshot({
            path: info.outputPath("page-review-complete.png"),
            fullPage: true,
        });
    });

test("complex ruled public scan retains table columns instead of a wall of text", async ({
    page,
}, info) => {
    test.setTimeout(180000);
    test.skip(!process.env.PDF_OCR_COMPLEX_TABLE_FILE, "Set local public estimate page");
    const review = await upload(page, process.env.PDF_OCR_COMPLEX_TABLE_FILE!);
    expect(review.pages[0].status).toBe("ready");
    const tables = review.pages[0].blocks.filter((b: any) => b.kind === "table");
    expect(tables.some((t: any) => t.rows[0].length === 5)).toBe(true);
    const table = tables.find((t: any) => t.rows[0].length === 5);
    expect(table.rows.at(-1)[3]).toMatch(/^20(?:\n|$)/);
    expect(table.rows.at(-1)[4]).toContain("426,00");
    await expect(page.getByLabel("Распознанный лист страницы 1", { exact: true })).toBeVisible();
    await expect(page.getByRole("checkbox")).toBeEnabled();
    await page.screenshot({ path: info.outputPath("public-table.png"), fullPage: true });
    await writeFile(info.outputPath("review.json"), JSON.stringify(review));
});

test("estimate merged header: thirteen columns stay editable and export as real Excel cells", async ({
    page,
}, info) => {
    test.setTimeout(180000);
    test.skip(!process.env.PDF_OCR_COMPLEX_HEADER_FILE, "Set local public first estimate page");
    const review = await upload(page, process.env.PDF_OCR_COMPLEX_HEADER_FILE!);
    await writeFile(info.outputPath("review.json"), JSON.stringify(review));
    expect(review.pages[0].status).toBe("ready");
    const table = review.pages[0].blocks.find(
        (b: any) => b.kind === "table" && b.rows[0].length === 13,
    );
    expect(table).toBeTruthy();
    expect(table.merges.length).toBeGreaterThan(0);
    await expect(page.getByLabel("Распознанный лист страницы 1", { exact: true })).toBeVisible();
    await expect(page.getByRole("checkbox")).toBeEnabled();
    await page.screenshot({ path: info.outputPath("thirteen-columns.png"), fullPage: true });
    await page
        .getByText(
            "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
            { exact: true },
        )
        .click();
    const response = page.waitForResponse(
        (r) =>
            r.request().method() === "POST" &&
            /\/api\/pdf-to-docx\/[^/]+\/xlsx$/.test(new URL(r.url()).pathname),
    );
    await page
        .getByRole("button", { name: "Создать Excel и перейти к проверке маскировки", exact: true })
        .click();
    const result = await response;
    expect(result.ok()).toBe(true);
    const zip = await JSZip.loadAsync(await result.body());
    await writeFile(
        info.outputPath("recognized.xlsx"),
        await zip.file("recognized.xlsx")!.async("nodebuffer"),
    );
});
