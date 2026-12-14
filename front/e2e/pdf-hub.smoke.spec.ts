import { readFile, writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

for (const kind of ["docx", "xlsx"] as const) {
    test(`PDF hub → ${kind}: OCR correction, existing review, real files and own YAML recovery`, async ({
        page,
        context,
    }, info) => {
        test.setTimeout(180000);
        const fixture =
            kind === "docx"
                ? process.env.PDF_OCR_ATTRIBUTES_FILE
                : process.env.PDF_TO_DOCX_ACCEPTANCE_FILE;
        test.skip(
            !fixture || process.env.AUTH_ACCESS_MODE !== "temporary",
            "Requires external synthetic PDF and local stack",
        );
        await context.request.post("/api/auth/temporary", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            maxRedirects: 0,
        });
        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await page.getByRole("tab", { name: /PDF/ }).click();
        await page.getByRole("button", { name: "Распознать скан в Word или Excel" }).click();
        await page
            .getByRole("tab", {
                name: kind === "docx" ? "Word + YAML" : "Excel + YAML",
                exact: true,
            })
            .click();
        await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
            name: "synthetic.pdf",
            mimeType: "application/pdf",
            buffer: await readFile(fixture!),
        });
        await page.getByRole("button", { name: "Распознать PDF", exact: true }).click();
        const acknowledgement = page.getByRole("checkbox");
        await expect(acknowledgement).toBeEnabled({ timeout: 120000 });
        await page
            .getByText(
                "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
                { exact: true },
            )
            .click();
        // Capture the real generated immutable source without initiating a second conversion.
        const converted = page.waitForResponse(
            (r) =>
                r.request().method() === "POST" &&
                new URL(r.url()).pathname.endsWith(`/${kind}`) &&
                r.url().includes("/api/pdf-to-docx/"),
        );
        await page
            .getByRole("button", {
                name: `Создать ${kind === "docx" ? "Word" : "Excel"} и перейти к проверке маскировки`,
            })
            .click();
        const response = await converted;
        expect(response.ok()).toBe(true);
        const raw = await response.body();
        const source =
            kind === "xlsx"
                ? await (await JSZip.loadAsync(raw)).file("recognized.xlsx")!.async("nodebuffer")
                : raw;
        await writeFile(info.outputPath(`recognized.${kind}`), source);
        await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).not.toBeChecked();
        if (kind === "docx") await page.getByRole("button", { name: "Всё", exact: true }).click();
        else {
            await page.getByRole("button", { name: "Снять всё", exact: true }).click();
            await page.getByText("Суммы", { exact: true }).click();
        }
        await page.getByRole("button", { name: "Начать проверку предложений" }).click();
        if (kind === "docx") {
            await page
                .getByRole("button", { name: "Принять оставшиеся предложения", exact: true })
                .click();
        } else {
            const cards = page.locator("[data-money-id]");
            await expect(cards.first()).toBeVisible({ timeout: 60000 });
            const hint = cards.filter({ hasText: "1250" }).filter({ hasText: "На проверке" });
            expect(await hint.count()).toBeGreaterThan(0);
            for (const card of await cards.all())
                await card.getByRole("button", { name: "Подтвердить", exact: true }).click();
            const plan = page.getByLabel("План экспорта сумм", { exact: true });
            await expect(plan).toContainText("План подготовлен", { timeout: 30000 });
            await plan
                .getByRole("button", { name: "Посмотреть изменения и предупреждения" })
                .click();
            const dialog = page.getByRole("dialog", { name: "Изменения расчётов и диаграмм" });
            await dialog
                .getByText("Проверил план изменений и возможные повторы", { exact: true })
                .click();
            await dialog
                .getByRole("button", {
                    name: "Подтвердить план и сформировать результат",
                    exact: true,
                })
                .click();
        }
        const document = page.getByRole("button", {
            name: kind === "docx" ? /^Только DOCX/ : /^Только XLSX/,
        });
        await expect(document).toBeEnabled({ timeout: 30000 });
        await expect(page.getByLabel("Статистика проверки документа")).toBeVisible();
        for (const [name, filename] of [
            [document, `masked.${kind}`],
            [page.getByRole("button", { name: /^Только ключи/ }), "keys.yaml"],
            [
                page.getByRole("button", {
                    name: kind === "docx" ? /^DOCX \+ ключи/ : /^XLSX \+ ключи/,
                }),
                "bundle.zip",
            ],
        ] as const) {
            const event = page.waitForEvent("download");
            await name.click();
            await (await event).saveAs(info.outputPath(filename));
        }
        await expect(page.getByRole("button", { name: "Печать", exact: true })).toBeEnabled();
        await expect(
            page.getByRole("button", { name: "Подготовить письмо", exact: true }),
        ).toBeEnabled();
        await page.screenshot({ path: info.outputPath("result.png"), fullPage: true });
        await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
        await page.getByRole("menuitemradio", { name: "Демаскировка" }).click();
        await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
        await page.setInputFiles(
            `input[type="file"][accept*=".${kind}"]`,
            info.outputPath(`masked.${kind}`),
        );
        await page.setInputFiles(
            'input[type="file"][accept*=".yaml"]',
            info.outputPath("keys.yaml"),
        );
        await page.getByRole("button", { name: "Восстановить данные" }).click();
        const restored = page.getByRole("button", { name: "Скачать файл", exact: true });
        await expect(restored).toBeEnabled({ timeout: 30000 });
        const saved = page.waitForEvent("download");
        await restored.click();
        await (await saved).saveAs(info.outputPath(`restored.${kind}`));
    });
}
