import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

const fixtures = process.env.E2E_OFFICE_FORMAT_FIXTURES;
test.skip(
    !fixtures || process.env.E2E_OPERATOR_QUEUE !== "true",
    "Requires the isolated profile test stand",
);

for (const [profile, label] of [
    ["basic", "Базовый"],
    ["enhanced", "Повышенный"],
    ["strict", "Строгий"],
] as const) {
    test(`queue submits mixed files and opens any completed review (${profile})`, async ({
        browser,
        context,
        page,
        baseURL,
    }) => {
        test.setTimeout(240_000);
        page.setDefaultTimeout(20_000);
        const headers = { Origin: baseURL! };
        expect(
            (
                await context.request.post("/api/auth/temporary", { headers, maxRedirects: 0 })
            ).status(),
        ).toBe(303);
        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await page
            .getByRole("radiogroup", { name: "Профиль информационной безопасности" })
            .getByText(label, { exact: true })
            .click();
        await page.getByRole("button", { name: "Подтвердить профиль" }).click();
        const source = async (extension: string) => readFile(`${fixtures}/synthetic.${extension}`);
        const archive = new JSZip();
        archive.file("inside.docx", await source("docx"));
        archive.file("inside.xlsx", await source("xlsx"));
        const archiveBytes = await archive.generateAsync({ type: "nodebuffer" });
        const scanBytes = await source("pdf");
        const picker = page.getByLabel("Загрузить документ для маскировки");
        for (const input of [
            { name: "direct.pdf", mimeType: "application/pdf", buffer: scanBytes },
            { name: "direct.zip", mimeType: "application/zip", buffer: archiveBytes },
        ]) {
            await picker.setInputFiles(input);
            const setup = page.getByRole("region", { name: "Профиль маскирования" });
            await expect(setup.getByText(input.name, { exact: true })).toBeVisible();
            await expect(setup.getByRole("button", { name: "Начать анализ" })).toBeEnabled();
            await setup.getByRole("button", { name: "Назад к документу", exact: true }).click();
            if (input.mimeType === "application/pdf") {
                await page
                    .getByRole("button", { name: "Выбрать другой файл", exact: true })
                    .click();
            }
            await page.getByRole("tab", { name: /^Word \/ Excel/ }).click();
        }
        await page.getByRole("button", { name: "Документы", exact: true }).click();
        await page.getByRole("button", { name: "Очередь обработки", exact: true }).click();
        const queue = page.getByRole("region", { name: "Очередь обработки" });
        await expect(queue.getByText("Заданий пока нет.")).toBeVisible();

        const types = ["docx", "xlsx", "xlsm", "rtf"] as const;
        const office = await Promise.all(
            types.map(async (ext) => ({
                name: `test.${ext}`,
                mimeType: "application/octet-stream",
                buffer: await source(ext),
            })),
        );
        await queue.getByLabel("Файлы для очереди").setInputFiles([
            ...office,
            { name: "scan-a.pdf", mimeType: "application/pdf", buffer: scanBytes },
            { name: "scan-b.pdf", mimeType: "application/pdf", buffer: scanBytes },
            {
                name: "source.zip",
                mimeType: "application/zip",
                buffer: archiveBytes,
            },
        ]);
        for (const name of [
            ...office.map((file) => file.name),
            "scan-a.pdf",
            "scan-b.pdf",
            "source.zip",
        ]) {
            await expect(
                page
                    .getByRole("region", { name: "Параметры анализа" })
                    .getByText(name, { exact: true }),
            ).toBeVisible();
            if (name.endsWith(".pdf")) {
                const amount = page
                    .getByRole("dialog", { name: "Настройка анализа" })
                    .getByRole("checkbox", { name: "Суммы", exact: true });
                await amount.waitFor({ state: "attached" });
                if (!(await amount.isChecked())) {
                    await amount.focus();
                    await page.keyboard.press("Space");
                }
                await expect(amount).toBeChecked();
            }
            await page
                .getByRole("dialog", { name: "Настройка анализа" })
                .getByRole("button", {
                    name: name === "source.zip" ? "Начать анализ" : "Начать для этого файла",
                    exact: true,
                })
                .click();
        }

        const row = (name: string) =>
            queue.getByRole("row").filter({
                has: page.getByRole("button", { name, exact: true }),
            });
        for (const name of office.map((file) => file.name)) {
            await expect(
                row(name).getByRole("button", { name: "Открыть рецензию", exact: true }),
            ).toBeVisible({ timeout: 90_000 });
        }
        await row("test.xlsx").getByRole("button", { name: "Открыть рецензию" }).click();
        await expect(
            page.getByRole("heading", { name: "test.xlsx", exact: true, level: 1 }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Назад к документам", exact: true }).click();

        const scanB = row("scan-b.pdf").getByRole("button", { name: "Открыть рецензию" });
        await expect(scanB).toBeVisible({ timeout: 90_000 });
        await scanB.click();
        const pdfReview = page.getByRole("heading", { name: "Проверка данных PDF", exact: true });
        const accepted = page.getByRole("button", { name: /Принятые предложения/ });
        const backToQueue = page.getByRole("button", { name: "Назад к заданиям" });
        await expect(pdfReview).toBeVisible();
        await page.getByRole("button", { name: "Принять", exact: true }).first().click();
        await expect(accepted).toBeVisible();
        await backToQueue.click();
        await row("scan-a.pdf").getByRole("button", { name: "Открыть рецензию" }).click();
        await expect(pdfReview).toBeVisible();
        await expect(accepted).toHaveCount(0);
        await backToQueue.click();
        await scanB.click();
        await expect(accepted).toBeVisible();
        await backToQueue.click();

        await row("source.zip").getByRole("button", { name: "Открыть пакет" }).click();
        await expect(page.getByRole("checkbox", { name: "Выбрать inside.xlsx" })).toBeVisible({
            timeout: 45_000,
        });
        await page.getByRole("checkbox", { name: "Выбрать inside.xlsx" }).check();
        await page.getByRole("button", { name: "Запустить выбранные" }).click();
        const child = page.getByRole("row").filter({ hasText: "inside.xlsx" });
        await expect(child.getByText("Готов к проверке", { exact: true })).toBeVisible({
            timeout: 60_000,
        });
        await child.getByRole("button", { name: "Открыть", exact: true }).click();
        await expect(
            page.getByRole("heading", { name: "inside.xlsx", exact: true, level: 1 }),
        ).toBeVisible();

        const listed = await context.request.get("/api/review-pdf");
        const scans = (await listed.json()).documents;
        expect(scans).toHaveLength(2);
        expect(scans.map((scan: { profile: string }) => scan.profile)).toEqual([profile, profile]);
        expect(scans[0].id).not.toEqual(scans[1].id);
        const other = await browser.newContext({ baseURL });
        try {
            await other.request.post("/api/auth/temporary", { headers, maxRedirects: 0 });
            for (const path of [
                "/api/review-pdf",
                "/api/office/documents-overview",
                "/api/office/batches",
            ]) {
                const response = await other.request.get(path);
                expect(response.status()).toBe(200);
                expect(Object.values(await response.json())).toEqual([[]]);
            }
            expect((await other.request.get(`/api/pdf-review/${scans[0].id}`)).status()).toBe(404);
        } finally {
            await other.close();
        }
    });
}
