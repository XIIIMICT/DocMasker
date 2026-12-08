import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

test("scanned PDF correction, table, acknowledgement reset and actual DOCX", async ({ page }) => {
    test.setTimeout(120_000);
    const source = process.env.PDF_TO_DOCX_ACCEPTANCE_FILE;
    test.skip(!source, "Provide an external synthetic scanned PDF and isolated native backend.");
    const original = await readFile(source!);
    await page.goto("/login");
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await page.goto("/pdf-to-docx");
    await page.getByLabel("Скан PDF").setInputFiles(source!);
    await page.getByRole("button", { name: "Распознать PDF", exact: true }).click();
    const checked = page.getByRole("checkbox");
    const generate = page.getByRole("button", {
        name: "Создать Word и перейти к проверке маскировки",
    });
    await expect(checked).toBeEnabled({ timeout: 90_000 });
    await expect(generate).toBeDisabled();
    await page
        .getByText(
            "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
            { exact: true },
        )
        .click();
    await expect(generate).toBeEnabled();
    await page
        .getByRole("textbox", { name: "Страница 1, текст 5", exact: true })
        .fill("Исправлено в браузере перед Word.");
    await expect(checked).not.toBeChecked();
    await expect(generate).toBeDisabled();
    await page
        .getByRole("textbox", { name: "Страница 1, строка 2, столбец 1", exact: true })
        .fill("2");
    await page
        .getByText(
            "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
            { exact: true },
        )
        .click();
    const downloaded = page.waitForEvent("download");
    await generate.click();
    const download = await downloaded;
    const file = await download.path();
    expect(file).toBeTruthy();
    const archive = await JSZip.loadAsync(await readFile(file!));
    const xml = await archive.file("word/document.xml")!.async("string");
    expect(xml).toContain("Исправлено в браузере перед Word.");
    expect(xml).toContain("Количество");
    expect(xml).toContain("1250");
    expect(xml).toContain("<w:tbl>");
    expect(
        createHash("sha256")
            .update(await readFile(source!))
            .digest("hex"),
    ).toBe(createHash("sha256").update(original).digest("hex"));
    if (process.env.PDF_TO_DOCX_ARTIFACT_DIR) {
        await download.saveAs(`${process.env.PDF_TO_DOCX_ARTIFACT_DIR}/browser-corrected.docx`);
        await expect(page.locator(".docx-wrapper")).toBeVisible();
        await page.screenshot({
            path: `${process.env.PDF_TO_DOCX_ARTIFACT_DIR}/durable-docx.png`,
            fullPage: true,
        });
    }
});

test("same corrected OCR draft emits text XLSX and bound pending price hints", async ({ page }) => {
    test.setTimeout(120_000);
    const source = process.env.PDF_TO_DOCX_ACCEPTANCE_FILE;
    test.skip(!source, "Provide an external synthetic scanned PDF and isolated durable backend.");
    let submissions = 0;
    page.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/api/pdf-to-docx"))
            submissions++;
    });
    await page.goto("/login");
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await page.goto("/pdf-to-docx");
    await page.getByLabel("Скан PDF").setInputFiles(source!);
    await page.getByRole("button", { name: "Распознать PDF", exact: true }).click();
    await expect(page.getByRole("checkbox")).toBeEnabled({ timeout: 90_000 });
    await page
        .getByRole("textbox", { name: "Страница 1, строка 2, столбец 1", exact: true })
        .fill("20");
    await page.getByRole("button", { name: "Excel", exact: true }).click();
    await expect(
        page.getByRole("textbox", { name: "Страница 1, строка 2, столбец 1", exact: true }),
    ).toHaveValue("20");
    await page
        .getByText(
            "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
            { exact: true },
        )
        .click();
    const downloaded = page.waitForEvent("download");
    await page
        .getByRole("button", { name: "Создать Excel и перейти к проверке маскировки" })
        .click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe("recognized.xlsx");
    const bytes = await readFile((await download.path())!);
    const archive = await JSZip.loadAsync(bytes);
    const sheet = await archive.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(sheet).toContain("1250");
    expect(sheet).toContain("20");
    expect(sheet).not.toContain("<f>");
    const context = JSON.parse(
        (await page.locator("[data-pdf-import-context]").getAttribute("data-pdf-import-context"))!,
    );
    expect(context.source_sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(context.candidates).toHaveLength(1);
    expect(context.candidates[0].text).toBe("1250");
    expect(context.money_review.decisions[0].decision).toBe("pending");
    expect(submissions).toBe(1);
    if (process.env.PDF_TO_DOCX_ARTIFACT_DIR) {
        await download.saveAs(`${process.env.PDF_TO_DOCX_ARTIFACT_DIR}/browser-generated.xlsx`);
        await writeFile(
            `${process.env.PDF_TO_DOCX_ARTIFACT_DIR}/browser-handoff.json`,
            JSON.stringify(context, null, 2),
        );
        await page.screenshot({
            path: `${process.env.PDF_TO_DOCX_ARTIFACT_DIR}/durable-xlsx.png`,
            fullPage: true,
        });
    }
});

test("recognition cancellation uses the existing durable job cancellation URL", async ({
    page,
}) => {
    const source = process.env.PDF_TO_DOCX_ACCEPTANCE_FILE;
    test.skip(!source, "Provide an external synthetic scanned PDF.");
    const id = "11111111-1111-4111-8111-111111111111";
    let cancelled = false;
    await page.route("**/api/pdf-to-docx", (route) =>
        route.fulfill({
            status: 202,
            json: {
                job_id: id,
                status: "queued",
                status_url: `/api/jobs/${id}`,
                result_url: `/api/jobs/${id}/result`,
            },
        }),
    );
    await page.route(`**/api/jobs/${id}`, (route) => {
        if (route.request().method() === "DELETE") cancelled = true;
        return route.fulfill({ status: 200, json: { status: "queued", progress: 10 } });
    });
    await page.goto("/login");
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await page.goto("/pdf-to-docx");
    await page.getByLabel("Скан PDF").setInputFiles(source!);
    await page.getByRole("button", { name: "Распознать PDF", exact: true }).click();
    await page.getByRole("button", { name: "Отменить распознавание", exact: true }).click();
    await expect(
        page.getByRole("alert").filter({ hasText: "Запрошена отмена распознавания." }),
    ).toBeVisible();
    expect(cancelled).toBe(true);
});
