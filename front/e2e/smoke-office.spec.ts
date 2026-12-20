import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

import { SAMPLE_DOCX, switchMode } from "./_helpers";
import { DATA_FILE_INPUT } from "./helpers/selectors";

test("предпросмотр Word отображается в изолированном фрейме", async ({ page }) => {
    await page.goto("/");
    await page.setInputFiles(DATA_FILE_INPUT, SAMPLE_DOCX);
    const frame = page.locator('iframe[title="Предпросмотр документа"]');
    await expect(frame).toHaveAttribute("sandbox", "allow-same-origin");
    const contents = page.frameLocator('iframe[title="Предпросмотр документа"]');
    await expect(contents.locator("p").first()).toBeVisible({ timeout: 30_000 });
    await expect(contents.locator("body")).toContainText("Иван Петров");
    await expect(contents.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute(
        "content",
        /script-src 'none'/,
    );
});

test("предпросмотр не запускает встроенный HTML документа", async ({ page }) => {
    const zip = await JSZip.loadAsync(await readFile(SAMPLE_DOCX));
    const main = await zip.file("word/document.xml")?.async("string");
    const relations = await zip.file("word/_rels/document.xml.rels")?.async("string");
    if (!main || !relations) throw new Error("Synthetic DOCX fixture is incomplete");
    zip.file(
        "word/document.xml",
        main.replace("</w:body>", '<w:altChunk r:id="rIdSynthetic"/></w:body>'),
    );
    zip.file(
        "word/_rels/document.xml.rels",
        relations.replace(
            "</Relationships>",
            '<Relationship Id="rIdSynthetic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="synthetic.html"/></Relationships>',
        ),
    );
    zip.file(
        "word/synthetic.html",
        '<script>parent.document.body.dataset.previewExecuted="yes"</script>',
    );
    await page.goto("/");
    await page.setInputFiles(DATA_FILE_INPUT, {
        name: "synthetic.docx",
        mimeType: "application/octet-stream",
        buffer: await zip.generateAsync({ type: "nodebuffer" }),
    });
    const frame = page.frameLocator('iframe[title="Предпросмотр документа"]');
    await expect(frame.locator("p").first()).toBeVisible({ timeout: 30_000 });
    await expect(frame.locator("iframe")).toHaveCount(0);
    await expect(page.locator("body")).not.toHaveAttribute("data-preview-executed");
});

test("подтверждённый DOCX можно восстановить по документу и ключам", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await page.setInputFiles(DATA_FILE_INPUT, SAMPLE_DOCX);
    await page.getByRole("button", { name: "Замаскировать" }).click();
    const review = page.getByRole("region", { name: "Проверка документа" });
    await expect(review.getByRole("button", { name: "Принять показанные" })).toBeEnabled({
        timeout: 60_000,
    });
    await review.getByRole("button", { name: "Принять показанные" }).click();
    const confirm = review.getByRole("button", { name: "Подтвердить и подготовить документ" });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    const downloadDocument = review.getByRole("button", { name: "Скачать документ" });
    await expect(downloadDocument).toBeVisible({ timeout: 60_000 });
    const [masked] = await Promise.all([page.waitForEvent("download"), downloadDocument.click()]);
    const [keys] = await Promise.all([
        page.waitForEvent("download"),
        review.getByRole("button", { name: "Скачать ключи" }).click(),
    ]);
    const maskedPath = await masked.path();
    const keysPath = await keys.path();
    expect(maskedPath).toBeTruthy();
    expect(keysPath).toBeTruthy();

    await switchMode(page, "Демаскировка");
    await page.locator(DATA_FILE_INPUT).setInputFiles([
        {
            name: "masked.docx",
            mimeType: "application/octet-stream",
            buffer: await readFile(maskedPath!),
        },
        { name: "keys.yaml", mimeType: "application/yaml", buffer: await readFile(keysPath!) },
    ]);
    const demask = page.getByRole("button", { name: "Демаскировать", exact: true });
    await expect(demask).toBeEnabled();
    await demask.click();
    const save = page.getByRole("button", { name: "Скачать файл" });
    await expect(save).toBeEnabled({ timeout: 30_000 });
    const [restored] = await Promise.all([page.waitForEvent("download"), save.click()]);
    const restoredPath = await restored.path();
    expect(restoredPath).toBeTruthy();
    expect(await readFile(restoredPath!)).toEqual(await readFile(SAMPLE_DOCX));
});

test("XLSX открывается с координатами найденных фрагментов", async ({ page }) => {
    test.setTimeout(120_000);
    const sampleXlsx = fileURLToPath(new URL("./fixtures/sample.xlsx", import.meta.url));
    await page.goto("/");
    await page.setInputFiles(DATA_FILE_INPUT, sampleXlsx);
    const start = page.getByRole("button", { name: "Начать анализ" });
    await expect(start).toBeEnabled({ timeout: 20_000 });
    await start.click();
    const review = page.getByRole("region", { name: "Проверка документа" });
    await expect(review).toContainText("XLSX");
    await expect(
        review.getByRole("region", { name: "Найденные фрагменты" }).getByText(/Учебный лист · A2/),
    ).toBeVisible({ timeout: 60_000 });
});

test("после Word обрабатывается XLSM, макрос удаляется и оригинал восстанавливается", async ({
    page,
}) => {
    test.setTimeout(120_000);
    const sampleXlsm = fileURLToPath(new URL("./fixtures/sample.xlsm", import.meta.url));
    await page.goto("/");
    await page.setInputFiles(DATA_FILE_INPUT, SAMPLE_DOCX);
    await page.setInputFiles(DATA_FILE_INPUT, sampleXlsm);
    const start = page.getByRole("button", { name: "Начать анализ" });
    await expect(start).toBeEnabled({ timeout: 20_000 });
    await start.click();
    const review = page.getByRole("region", { name: "Проверка документа" });
    await expect(review).toContainText("XLSM");
    await expect(
        review.getByRole("region", { name: "Найденные фрагменты" }).getByText(/Учебный лист · A2/),
    ).toBeVisible({ timeout: 60_000 });
    await review.getByRole("button", { name: "Принять показанные" }).click();
    const confirm = review.getByRole("button", { name: "Подтвердить и подготовить документ" });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    const downloadDocument = review.getByRole("button", { name: "Скачать документ" });
    await expect(downloadDocument).toBeVisible({ timeout: 60_000 });
    const [masked] = await Promise.all([page.waitForEvent("download"), downloadDocument.click()]);
    const [keys] = await Promise.all([
        page.waitForEvent("download"),
        review.getByRole("button", { name: "Скачать ключи" }).click(),
    ]);
    expect(masked.suggestedFilename()).toMatch(/\.xlsx$/);
    const maskedPath = await masked.path();
    const keysPath = await keys.path();
    const workbook = await JSZip.loadAsync(await readFile(maskedPath));
    expect(workbook.file("xl/vbaProject.bin")).toBeNull();

    await switchMode(page, "Демаскировка");
    await page.locator(DATA_FILE_INPUT).setInputFiles([
        {
            name: "masked.xlsx",
            mimeType: "application/octet-stream",
            buffer: await readFile(maskedPath),
        },
        { name: "keys.yaml", mimeType: "application/yaml", buffer: await readFile(keysPath) },
    ]);
    const demask = page.getByRole("button", { name: "Демаскировать", exact: true });
    await expect(demask).toBeEnabled();
    await demask.click();
    const save = page.getByRole("button", { name: "Скачать файл" });
    await expect(save).toBeEnabled({ timeout: 30_000 });
    await expect(page.getByText(/Восстановленный файл может содержать макросы/)).toBeVisible();
    const [restored] = await Promise.all([page.waitForEvent("download"), save.click()]);
    expect(restored.suggestedFilename()).toMatch(/\.xlsm$/);
    expect(await readFile(await restored.path())).toEqual(await readFile(sampleXlsm));
});
