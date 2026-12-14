import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

test("session overview previews authorized results and deletes only the checked documents", async ({
    page,
    context,
    browser,
    baseURL,
}, info) => {
    const fixtures = process.env.E2E_OFFICE_FORMAT_FIXTURES;
    test.skip(
        !fixtures || process.env.E2E_OFFICE_STAGES !== "true",
        "Requires the isolated synthetic Office stand",
    );
    test.setTimeout(120000);
    const origin = { Origin: baseURL! };
    expect(
        (
            await context.request.post("/api/auth/temporary", { headers: origin, maxRedirects: 0 })
        ).status(),
    ).toBe(303);

    async function prepare(name: string, extension: string, ready: boolean) {
        const response = await context.request.post("/api/office/documents", {
            headers: origin,
            multipart: {
                file: {
                    name,
                    mimeType: "application/octet-stream",
                    buffer: await readFile(`${fixtures}/synthetic.${extension}`),
                },
                selected_types: '["person"]',
            },
        });
        expect(response.status()).toBe(202);
        const { id } = await response.json();
        const path = `/api/office/documents/${id}`;
        const snapshot = async () => (await context.request.get(path)).json();
        await expect.poll(async () => (await snapshot()).state, { timeout: 40000 }).toBe("ready");
        if (!ready) return id;
        const document = await snapshot();
        const edited = await context.request.patch(path, {
            headers: origin,
            data: {
                revision: document.revision,
                decisions: document.review.proposals.map((proposal: object) => ({
                    ...proposal,
                    accepted: true,
                })),
            },
        });
        expect(edited.status()).toBe(200);
        const editedDocument = await edited.json();
        const confirmed = await context.request.post(`${path}/confirm`, {
            headers: origin,
            data: {
                revision: editedDocument.revision,
                allow_no_matches: document.review.proposals.length === 0,
            },
        });
        expect(confirmed.status()).toBe(202);
        await expect
            .poll(async () => (await snapshot()).state, { timeout: 40000 })
            .toBe("confirmed");
        return id;
    }
    const docx = await prepare("Договор.docx", "docx", true);
    const xlsm = await prepare("Реестр.xlsm", "xlsm", true);
    await prepare("Приложение.rtf", "rtf", false);

    const another = await browser.newContext({ baseURL });
    try {
        await another.request.post("/api/auth/temporary", { headers: origin, maxRedirects: 0 });
        expect(
            (await (await another.request.get("/api/office/documents-overview")).json()).documents,
        ).toEqual([]);
        expect((await another.request.get(`/api/office/documents/${docx}/result`)).status()).toBe(
            404,
        );
    } finally {
        await another.close();
    }

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("button", { name: "Документы", exact: true }).click();
    const overview = page.getByRole("region", { name: "Обзор выгрузки" });
    await expect(overview.getByText("2 из 3 готовы к выгрузке")).toBeVisible();
    const signed = overview.getByRole("row").filter({ hasText: "Договор.docx" });
    await signed.getByText("Договор.docx", { exact: true }).click();
    await expect(overview.getByRole("heading", { name: "Договор.docx" })).toBeVisible();
    const preview = overview.locator(".session-documents__preview");
    await expect(preview.locator("section.docx").first()).toBeVisible();
    await expect(preview).not.toContainText("Иван Петров");

    const receive = page.waitForEvent("download");
    await overview.getByRole("button", { name: "Скачать документ", exact: true }).click();
    const bytes = await readFile((await (await receive).path())!);
    const doc = await JSZip.loadAsync(bytes);
    expect(await doc.file("word/document.xml")!.async("string")).not.toContain("Иван Петров");

    await page.evaluate(() => {
        window.open = (url) => {
            document.body.dataset.mailDraft = String(url);
            return null;
        };
    });
    const attachment = page.waitForEvent("download");
    await overview.getByRole("button", { name: "Отправить", exact: true }).click();
    expect((await attachment).suggestedFilename()).toBe("document.docx");
    await expect(page.locator("body")).toHaveAttribute("data-mail-draft", /^mailto:/);
    const printSource = page.waitForRequest((request) =>
        request.url().endsWith(`/api/office/documents/${docx}/result`),
    );
    await overview.getByRole("button", { name: "Распечатать", exact: true }).click();
    await printSource;
    await expect(
        overview.getByRole("button", { name: "Скачать документ", exact: true }),
    ).toBeEnabled();
    await signed.locator('[data-slot="checkbox-content"]').click();
    await expect(signed.getByRole("checkbox", { name: "Выбрать Договор.docx" })).toBeChecked();
    await page.screenshot({ path: info.outputPath("готовые-документы.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
        overview.getByRole("button", { name: "Скачать документ", exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
    );
    await page.screenshot({
        path: info.outputPath("готовые-документы-мобильный.png"),
        fullPage: true,
    });

    await overview.getByRole("button", { name: "Удалить выбранные" }).click();
    await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Удалить", exact: true })
        .click();
    await expect(signed).toHaveCount(0);
    expect((await context.request.get(`/api/office/documents/${docx}/result`)).status()).toBe(404);
    expect((await context.request.get(`/api/office/documents/${xlsm}/result`)).status()).toBe(200);
    await overview.getByRole("button", { name: "Очистить сессию Office" }).click();
    await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Удалить", exact: true })
        .click();
    await expect(overview.getByText("В этой сессии пока нет документов.")).toBeVisible();
});
