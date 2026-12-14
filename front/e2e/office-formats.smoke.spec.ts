import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

test("unsupported RTF field is refused with a fixed reason and no downloadable partial result", async ({
    page,
    context,
}) => {
    test.skip(process.env.E2E_OFFICE_STAGES !== "true", "Requires isolated Office stages");
    test.setTimeout(60000);
    const entered = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(entered.status()).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.setInputFiles('input[type=file][accept*=".docx"]', {
        name: "unsupported.rtf",
        mimeType: "application/rtf",
        buffer: Buffer.from(
            '{\\rtf1\\ansi{\\field{\\*\\fldinst INCLUDEPICTURE "https://example.invalid/synthetic"}}}',
        ),
    });
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    const workspace = page.getByRole("region", { name: "Серверное подтверждение Office" });
    await expect(workspace.getByRole("alert")).toContainText("RTF содержит поля", {
        timeout: 45000,
    });
    await expect(
        workspace.getByRole("button", { name: "Скачать документ", exact: true }),
    ).toHaveCount(0);
});

test("RTF with Word theme metadata tells the operator to upload DOCX and exposes no download", async ({
    page,
    context,
}) => {
    test.skip(process.env.E2E_OFFICE_STAGES !== "true", "Requires isolated Office stages");
    test.setTimeout(60000);
    const entered = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(entered.status()).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.setInputFiles('input[type=file][accept*=".docx"]', {
        name: "unsupported.rtf",
        mimeType: "application/rtf",
        buffer: Buffer.from(String.raw`{\rtf1\ansi{\*\themedata 0102}Synthetic}`),
    });
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    const workspace = page.getByRole("region", { name: "Серверное подтверждение Office" });
    await expect(workspace.getByRole("alert")).toContainText(
        "Этот RTF содержит темы оформления или служебные данные Word, которые не поддерживаются. Пожалуйста, сохраните документ в формате DOCX и загрузите его",
        { timeout: 45000 },
    );
    await expect(
        workspace.getByRole("button", { name: "Скачать документ", exact: true }),
    ).toHaveCount(0);
    await expect(workspace.getByRole("button", { name: "Скачать ключ", exact: true })).toHaveCount(
        0,
    );
});

for (const kind of ["rtf", "xlsm"] as const)
    test(`new ${kind} import, confirmation and exact original through shared recovery`, async ({
        page,
        context,
    }, info) => {
        test.setTimeout(90000);
        test.skip(
            process.env.E2E_OFFICE_STAGES !== "true",
            "Requires isolated Office confirmation flag and synthetic fixtures",
        );
        const entered = await context.request.post("/api/auth/temporary", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            maxRedirects: 0,
        });
        expect(entered.status()).toBe(303);
        expect(entered.headers()["location"]).not.toContain("login");
        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        const source = await readFile(
            `${process.env.E2E_OFFICE_FORMAT_FIXTURES}/synthetic.${kind}`,
        );
        const sourceHash = createHash("sha256").update(source).digest("hex");
        await page.setInputFiles('input[type=file][accept*=".docx"]', {
            name: `synthetic.${kind}`,
            mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            buffer: source,
        });
        await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
        const workspace = page.getByRole("region", { name: "Серверное подтверждение Office" });
        await expect(workspace.locator("header").getByRole("status")).toContainText(
            "Готов к проверке",
            {
                timeout: 45000,
            },
        );
        await expect(
            workspace.getByRole("button", { name: "Подтвердить документ", exact: true }),
        ).toBeDisabled();
        if (kind === "xlsm") {
            const sheet = workspace.locator(".xlsx-review__silurus-viewer");
            await expect(sheet).toHaveAttribute("aria-busy", "false", { timeout: 30000 });
            expect((await sheet.boundingBox())!.height).toBeGreaterThan(240);
            await expect(
                workspace.getByRole("tab", { name: "Итоговый XLSX", exact: true }),
            ).toHaveCount(0);
            await expect(workspace.locator("article mark").first()).toBeVisible();
            await workspace
                .getByRole("button", { name: /^Принять во всей книге \(\d+\)$/ })
                .click();
            await expect(
                workspace.getByRole("button", { name: /Принятые предложения/ }),
            ).toBeVisible();
            await expect(
                workspace.getByRole("button", { name: "Скачать документ", exact: true }),
            ).toHaveCount(0);
            await expect(
                workspace.getByRole("button", { name: "Подтвердить документ", exact: true }),
            ).toBeEnabled();
        } else {
            for (let count = 0; count < 30; count++) {
                if (/Осталось решений: 0 из/.test(await workspace.innerText())) break;
                await workspace.getByRole("button", { name: "Принять", exact: true }).click();
                await expect(
                    workspace.getByRole("button", { name: "Принять", exact: true }),
                ).toBeEnabled();
            }
        }
        await workspace.getByRole("button", { name: "Подтвердить документ", exact: true }).click();
        const overview = page.getByRole("region", { name: "Обзор выгрузки" });
        await expect(overview.getByRole("heading", { name: "Готовые документы" })).toBeVisible({
            timeout: 45000,
        });
        await expect(
            overview.getByRole("row").filter({ hasText: `synthetic.${kind}` }),
        ).toContainText("Готов к выгрузке");
        const [keyDownload] = await Promise.all([
            page.waitForEvent("download"),
            overview.getByRole("button", { name: "Скачать YAML", exact: true }).click(),
        ]);
        const keyPath = info.outputPath("keys.yaml");
        await keyDownload.saveAs(keyPath);
        const [maskedDownload] = await Promise.all([
            page.waitForEvent("download"),
            overview.getByRole("button", { name: "Скачать документ", exact: true }).click(),
        ]);
        const maskedPath = info.outputPath("document.docx");
        await maskedDownload.saveAs(maskedPath);
        const masked = await JSZip.loadAsync(await readFile(maskedPath));
        const xml = (
            await Promise.all(
                Object.entries(masked.files)
                    .filter(([name]) => name.endsWith(".xml"))
                    .map(([, item]) => item.async("string")),
            )
        ).join("\n");
        expect(xml).not.toContain("Иван Петров");
        expect(Object.keys(masked.files).some((name) => /vba/i.test(name))).toBe(false);
        if (kind === "xlsm")
            await expect(overview.getByLabel("Замаскированная книга Excel")).toBeVisible();
        await page.screenshot({ path: info.outputPath("confirmed-1440.png"), fullPage: true });
        await overview.getByRole("button", { name: "Вернуться к проверке" }).click();
        if (kind === "xlsm")
            await expect(workspace.locator(".xlsx-review__silurus-viewer")).toHaveCount(1);
        await expect(
            workspace.getByRole("button", { name: "Отменить решение", exact: true }),
        ).toBeEnabled();
        await workspace.getByRole("button", { name: "Отменить решение", exact: true }).click();
        await expect(workspace.locator("header").getByRole("status")).toContainText(
            "Готов к проверке",
        );
        await expect(
            workspace.getByRole("button", { name: "Скачать документ", exact: true }),
        ).toHaveCount(0);
        await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
        await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
        await page.setInputFiles('input[type=file][accept*=".docx"]', [
            {
                name: kind === "xlsm" ? "different.xlsx" : "different.docx",
                mimeType: "application/octet-stream",
                buffer: await readFile(maskedPath),
            },
            {
                name: "independent.yaml",
                mimeType: "application/yaml",
                buffer: await readFile(keyPath),
            },
        ]);
        await page.getByRole("button", { name: "Восстановить данные", exact: true }).click();
        await expect(page.getByRole("button", { name: "Скачать файл", exact: true })).toBeEnabled({
            timeout: 45000,
        });
        const [restoredDownload] = await Promise.all([
            page.waitForEvent("download"),
            page.getByRole("button", { name: "Скачать файл", exact: true }).click(),
        ]);
        const restoredPath = info.outputPath(`original.${kind}`);
        await restoredDownload.saveAs(restoredPath);
        expect(
            createHash("sha256")
                .update(await readFile(restoredPath))
                .digest("hex"),
        ).toBe(sourceHash);
        const resumed = await context.request.post("/api/office/restore-original", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            multipart: {
                file: {
                    name: kind === "xlsm" ? "result.xlsx" : "result.docx",
                    mimeType: "application/octet-stream",
                    buffer: await readFile(maskedPath),
                },
                keys: {
                    name: "own.yaml",
                    mimeType: "application/yaml",
                    buffer: await readFile(keyPath),
                },
            },
        });
        expect(resumed.status()).toBe(202);
        await page.evaluate(
            (accepted) =>
                sessionStorage.setItem(
                    "docmasker.activeJob",
                    JSON.stringify({ mode: "unmask", accepted }),
                ),
            await resumed.json(),
        );
        await page.reload();
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await expect(page.getByRole("button", { name: "Скачать файл", exact: true })).toBeEnabled({
            timeout: 45000,
        });
        const [resumedDownload] = await Promise.all([
            page.waitForEvent("download"),
            page.getByRole("button", { name: "Скачать файл", exact: true }).click(),
        ]);
        const resumedPath = info.outputPath(`resumed-original.${kind}`);
        await resumedDownload.saveAs(resumedPath);
        expect(
            createHash("sha256")
                .update(await readFile(resumedPath))
                .digest("hex"),
        ).toBe(sourceHash);
    });
