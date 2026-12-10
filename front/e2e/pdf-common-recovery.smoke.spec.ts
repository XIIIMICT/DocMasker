import { readFileSync, mkdirSync, writeFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

const root = process.env.PDF_RECOVERY_ARTIFACTS;
test("common PDF recovery pair/ZIP picker and nested YAML drop preserve drafts and reject foreign keys", async ({
    page,
    context,
}) => {
    test.skip(
        process.env.PDF_COMMON_RECOVERY !== "1" || !root,
        "Requires frozen combined common-entry preview and actual masked downloads",
    );
    test.setTimeout(180000);
    page.setDefaultTimeout(20000);
    const output = `${root}/common`;
    mkdirSync(output, { recursive: true });
    await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
    const picker = page.getByLabel("Документ и YAML или ZIP-комплект", { exact: true });
    const pdf = readFileSync(`${root}/masked.pdf`),
        keys = readFileSync(`${root}/keys.yaml`),
        zip = readFileSync(`${root}/bundle.zip`);
    const pair = [
        { name: "independent.pdf", mimeType: "application/pdf", buffer: pdf },
        { name: "different.yml", mimeType: "application/yaml", buffer: keys },
    ];
    const packed = [{ name: "bundle-renamed.zip", mimeType: "application/zip", buffer: zip }];
    for (const method of ["pair-picker", "pair-drop", "zip-picker", "zip-drop"]) {
        if (method !== "pair-picker")
            await page.getByRole("button", { name: "Очистить", exact: true }).click();
        const files = method.startsWith("pair") ? pair : packed;
        if (method.endsWith("picker")) await picker.setInputFiles(files);
        else {
            await page.getByRole("tab", { name: "Ключи демаскировки", exact: true }).click();
            const data = await page.evaluateHandle(
                (files) => {
                    const value = new DataTransfer();
                    for (const f of files)
                        value.items.add(
                            new File([Uint8Array.from(f.bytes)], f.name, { type: f.mimeType }),
                        );
                    return value;
                },
                files.map((f) => ({ ...f, bytes: Array.from(f.buffer) })),
            );
            const target = page.getByRole("textbox", { name: "Ключи демаскировки", exact: true });
            await target.dispatchEvent("dragover", { dataTransfer: data });
            await target.dispatchEvent("drop", { dataTransfer: data });
        }
        await expect(page.getByTestId("pdf-recovery")).toBeVisible();
        expect(await page.locator('input[type="file"]').count()).toBe(1);
        await expect(page.getByTestId("pdf-recovery").locator('input[type="file"]')).toHaveCount(0);
        await page.getByRole("button", { name: "Восстановить PDF", exact: true }).click();
        const link = page.getByRole("link", { name: "Скачать восстановленный PDF" });
        await expect(link).toBeVisible({ timeout: 30000 });
        const download = page.waitForEvent("download");
        await link.click();
        await (await download).saveAs(`${output}/${method}-restored.pdf`);
        if (method === "pair-picker") {
            await page.getByRole("button", { name: /Режим: Демаскировка/ }).click();
            await page.getByRole("menuitemradio", { name: "Маскировка", exact: true }).click();
            await page
                .getByRole("textbox", { name: "Данные для маскировки", exact: true })
                .fill("Синтетический черновик");
            await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
            await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
            await expect(link).toBeVisible();
        }
        await page.screenshot({ path: `${output}/${method}.png`, fullPage: true });
    }
    for (const width of [1440, 390])
        for (const theme of ["Светлая", "Тёмная"]) {
            await page.setViewportSize({ width, height: 900 });
            await page.getByRole("tab", { name: theme, exact: true }).click();
            expect(
                await page.evaluate(() => document.documentElement.scrollWidth),
            ).toBeLessThanOrEqual(width + 2);
            await expect(
                page.getByRole("link", { name: "Скачать восстановленный PDF" }),
            ).toBeVisible();
            await page.screenshot({
                path: `${output}/layout-${width}-${theme}.png`,
                fullPage: true,
            });
        }
    const foreign = JSON.parse(keys.toString("utf8"));
    foreign.masked_sha256 = "0".repeat(64);
    await picker.setInputFiles([
        { ...pair[0], name: "same.pdf" },
        {
            name: "same.yaml",
            mimeType: "application/yaml",
            buffer: Buffer.from(JSON.stringify(foreign)),
        },
    ]);
    await expect(page.getByRole("link", { name: "Скачать восстановленный PDF" })).not.toBeVisible();
    await page.getByRole("button", { name: "Восстановить PDF", exact: true }).click();
    await expect(page.getByTestId("pdf-recovery").getByRole("alert")).toContainText(
        "Ключи не подходят",
        { timeout: 30000 },
    );
    await expect(page.getByRole("link", { name: "Скачать восстановленный PDF" })).not.toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");
    writeFileSync(
        `${output}/common-result.json`,
        JSON.stringify(
            {
                methods: 4,
                own_pair_independent_names: true,
                foreign_same_names_refused: true,
                mode_draft_preserved: true,
                layouts: 4,
            },
            null,
            2,
        ),
    );
});
