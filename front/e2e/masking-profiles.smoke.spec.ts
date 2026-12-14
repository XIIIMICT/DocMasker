import { readFile, writeFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";

type Kind = "docx" | "xlsx";
async function upload(page: Page, kind: Kind, expectBuiltin = true) {
    await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
    await page.setInputFiles(`input[type=file][accept*=".${kind}"]`, {
        name: `synthetic.${kind}`,
        mimeType: "application/octet-stream",
        buffer: await readFile(new URL(`./fixtures/review-attributes.${kind}`, import.meta.url)),
    });
    await expect(
        page.getByRole("heading", { name: "Профиль маскирования", exact: true }),
    ).toBeVisible();
    if (expectBuiltin)
        await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).not.toBeChecked();
}
async function only(page: Page, title: string) {
    await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
    await page.getByText(title, { exact: true }).filter({ visible: true }).last().click();
    await expect(page.getByRole("checkbox", { name: title, exact: true })).toBeChecked();
}

test.beforeEach(async ({ context, page }) => {
    test.skip(
        process.env.AUTH_ACCESS_MODE !== "temporary",
        "Requires the isolated local temporary entry",
    );
    const response = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
});
test("profiles: full screen, empty scope, derived manual state, undo and browser CRUD", async ({
    page,
}, info) => {
    test.setTimeout(60000);
    await upload(page, "docx");
    await only(page, "Физлица");
    await expect(page.getByText("Изменено вручную", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /^Публичное размещение/ }).click();
    await expect(page.getByText("По профилю", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Отменить смену профиля", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).not.toBeChecked();
    await page.getByRole("button", { name: "Сохранить как новый профиль", exact: true }).click();
    await page
        .getByRole("textbox", { name: "Название профиля", exact: true })
        .fill("Только учебные ФИО");
    await page
        .getByRole("textbox", { name: "Описание (необязательно)", exact: true })
        .fill("Синтетический тест");
    await page.getByRole("button", { name: "Сохранить профиль", exact: true }).click();
    await expect(page.getByText("По профилю", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Редактировать профиль", exact: true }).click();
    await page
        .getByRole("textbox", { name: "Название профиля", exact: true })
        .fill("ФИО — версия 2");
    await page.getByRole("button", { name: "Сохранить профиль", exact: true }).click();
    await expect(page.getByRole("button", { name: "ФИО — версия 2", exact: true })).toBeVisible();
    const stored = await page.evaluate(() =>
        JSON.parse(
            localStorage.getItem(
                Object.keys(localStorage).find((key) =>
                    key.startsWith("kashtanka.masking-profiles.v1:"),
                )!,
            )!,
        ),
    );
    expect(stored.profiles[0].profile_version).toBe(2);
    expect(stored.profiles[0].attribute_ids).toEqual(["person"]);
    await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
    await expect(page.getByRole("button", { name: "Начать анализ", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Сбросить к профилю", exact: true }).click();
    for (const [width, height] of [
        [1366, 768],
        [1920, 1080],
        [2560, 1440],
        [768, 1024],
        [390, 844],
    ]) {
        for (const theme of ["Светлая", "Тёмная"]) {
            await page.setViewportSize({ width: 1366, height: 900 });
            await page.getByRole("tab", { name: theme, exact: true }).click();
            await page.setViewportSize({ width, height });
            await expect
                .poll(
                    () =>
                        page.evaluate(() => ({
                            width: innerWidth,
                            scroll: document.documentElement.scrollWidth,
                        })),
                    { message: `Profile layout ${width} / ${theme}` },
                )
                .toEqual({ width, scroll: width });
            await page.screenshot({
                path: info.outputPath(`profiles-${width}-${theme}.png`),
                fullPage: true,
            });
        }
    }
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.reload();
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await upload(page, "docx", false);
    // The last saved profile survives reload; unsaved edits were never persisted.
    await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).not.toBeChecked();
    await page.getByRole("button", { name: "Удалить профиль", exact: true }).click();
    await page.getByRole("button", { name: "Удалить", exact: true }).click();
    expect(
        await page.evaluate(
            () =>
                JSON.parse(
                    localStorage.getItem(
                        Object.keys(localStorage).find((key) =>
                            key.startsWith("kashtanka.masking-profiles.v1:"),
                        )!,
                    )!,
                ).profiles,
        ),
    ).toEqual([]);
});
for (const kind of ["docx", "xlsx"] as const)
    test(`${kind}: profile analysis, preserved decisions and two downloadable reversible variants`, async ({
        page,
        context,
    }, info) => {
        test.setTimeout(150000);
        await upload(page, kind);
        const results: { document: Buffer; keys: Buffer }[] = [];
        for (const [i, title] of ["Физлица", "СНИЛС"].entries()) {
            await only(page, title);
            await page
                .getByRole("button", {
                    name: i ? "Повторить анализ" : "Начать анализ",
                    exact: true,
                })
                .click();
            const accept = page.getByRole("button", {
                name: kind === "docx" ? "Принять оставшиеся предложения" : "Принять все оставшиеся",
                exact: true,
            });
            await expect(accept).toBeEnabled({ timeout: 60000 });
            // Profile editing is a draft and cancel keeps the existing source and review.
            await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
            await expect(
                page.getByText(/прежние решения и результат будут сброшены/),
            ).toBeVisible();
            await page.getByRole("button", { name: "Назад к документу", exact: true }).click();
            await expect(accept).toBeEnabled();
            await accept.click();
            const docButton = page.getByRole("button", {
                name: new RegExp(`^Только ${kind.toUpperCase()}`),
            });
            await expect(docButton).toBeEnabled({ timeout: 30000 });
            await expect(page.getByLabel("Применённые типы", { exact: true })).toContainText(
                `${title} — 1`,
            );
            const docWait = page.waitForEvent("download");
            await docButton.click();
            const document = await readFile((await (await docWait).path())!);
            const keyWait = page.waitForEvent("download");
            await page.getByRole("button", { name: /^Только ключи/ }).click();
            const keys = await readFile((await (await keyWait).path())!);
            expect(keys.toString()).not.toContain(i ? "Физлица:" : "СНИЛС:");
            await writeFile(info.outputPath(`variant-${i}.${kind}`), document);
            await writeFile(info.outputPath(`variant-${i}.yaml`), keys);
            results.push({ document, keys });
            await page.screenshot({ path: info.outputPath(`result-${i}.png`), fullPage: true });
            await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
            await only(page, "Организации");
            await page.getByRole("button", { name: "Назад к документу", exact: true }).click();
            await expect(docButton).toBeEnabled();
            if (!i)
                await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
        }
        for (const [i, result] of results.entries()) {
            const restore = await context.request.post("/api/unmask-file", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                multipart: {
                    file: {
                        name: `variant.${kind}`,
                        mimeType: "application/octet-stream",
                        buffer: result.document,
                    },
                    keys: result.keys.toString(),
                },
            });
            expect(restore.status()).toBe(200);
            const zip = await JSZip.loadAsync(await restore.body());
            const name = Object.keys(zip.files).find((n) => n.endsWith(`.${kind}`))!;
            await writeFile(
                info.outputPath(`restored-${i}.${kind}`),
                await zip.file(name)!.async("nodebuffer"),
            );
            const wrong = await context.request.post("/api/unmask-file", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                multipart: {
                    file: {
                        name: `variant.${kind}`,
                        mimeType: "application/octet-stream",
                        buffer: result.document,
                    },
                    keys: results[1 - i].keys.toString(),
                },
            });
            expect(wrong.status()).toBe(422);
        }
    });
test("PDF: profile selects detectors, review stack/navigation and irreversible actual download", async ({
    page,
}, info) => {
    test.setTimeout(180000);
    const path = process.env.PDF_OCR_ATTRIBUTES_FILE;
    test.skip(!path, "Set the synthetic all-type scan fixture path");
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "synthetic.pdf",
        mimeType: "application/pdf",
        buffer: await readFile(path!),
    });
    // Two mounted destination panels own drafts; only the chosen destination is visible.
    await expect(
        page.getByRole("heading", { name: "Профиль маскирования", exact: true }).first(),
    ).toBeVisible();
    await only(page, "Физлица");
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    await expect(page.getByText(/Найдено: 2/)).toBeVisible({ timeout: 120000 });
    const accept = page.getByRole("button", { name: "Принять", exact: true });
    await expect(accept.first()).toBeEnabled();
    await accept.first().click();
    await expect(page.getByText("Принято: 1", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
    await page.getByRole("button", { name: "Назад к документу", exact: true }).click();
    await expect(page.getByText("Принято: 1", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Отклонить", exact: true }).first().click();
    await page.getByRole("button", { name: "Сформировать PDF", exact: true }).click();
    const downloadButton = page.getByRole("button", { name: "Скачать PDF", exact: true });
    await expect(downloadButton).toBeEnabled({ timeout: 30000 });
    const downloaded = page.waitForEvent("download");
    await downloadButton.click();
    await (await downloaded).saveAs(info.outputPath("masked.pdf"));
    await page.screenshot({ path: info.outputPath("pdf-result.png"), fullPage: true });
});

for (const kind of ["docx", "xlsx"] as const)
    test(`PDF to ${kind}: same profile and one OCR, corrected source, masked package and recovery`, async ({
        page,
        context,
    }, info) => {
        test.setTimeout(150000);
        const path = process.env.PDF_TO_DOCX_ACCEPTANCE_FILE;
        test.skip(!path, "Set the external synthetic table scan");
        let submissions = 0;
        page.on("request", (r) => {
            if (r.method() === "POST" && new URL(r.url()).pathname === "/api/pdf-to-docx")
                submissions++;
        });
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
            buffer: await readFile(path!),
        });
        await only(page, "Суммы");
        await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
        const ack = page.getByText(
            "Сверил всю страницу со сканом, исправил текст и проверил порядок чисел и столбцов",
            { exact: true },
        );
        await expect(ack).toBeVisible({ timeout: 90000 });
        await expect(page.getByRole("checkbox")).toBeEnabled();
        await ack.click();
        const conversion = page.waitForResponse(
            (response) =>
                response.request().method() === "POST" &&
                new RegExp(`/api/pdf-to-docx/[^/]+/${kind}$`).test(
                    new URL(response.url()).pathname,
                ),
            { timeout: 60000 },
        );
        await page
            .getByRole("button", {
                name: `Создать ${kind === "docx" ? "Word" : "Excel"} и перейти к проверке маскировки`,
                exact: true,
            })
            .click();
        expect((await conversion).ok()).toBe(true);
        // The profile was explicitly chosen before OCR: conversion starts existing
        // format analysis directly, without a second profile screen or acceptance.
        await expect(
            page.getByRole("heading", { name: "Профиль маскирования", exact: true }),
        ).not.toBeVisible();
        if (kind === "docx") {
            const accept = page.getByRole("button", {
                name: "Принять оставшиеся предложения",
                exact: true,
            });
            await expect(accept).toBeEnabled({ timeout: 30000 });
            await accept.click();
        } else {
            const cards = page.locator("[data-money-id]");
            await expect(cards.first()).toBeVisible({ timeout: 60000 });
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
        const downloadButton = page.getByRole("button", {
            name: new RegExp(`^Только ${kind.toUpperCase()}`),
        });
        await expect(downloadButton).toBeEnabled({ timeout: 30000 });
        const documentEvent = page.waitForEvent("download");
        await downloadButton.click();
        const document = await readFile((await (await documentEvent).path())!);
        const keysEvent = page.waitForEvent("download");
        await page.getByRole("button", { name: /^Только ключи/ }).click();
        const keys = await readFile((await (await keysEvent).path())!);
        expect(keys.toString()).toContain("Суммы:");
        await writeFile(info.outputPath(`from-pdf-masked.${kind}`), document);
        await writeFile(info.outputPath("from-pdf-keys.yaml"), keys);
        const response = await context.request.post("/api/unmask-file", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            multipart: {
                file: {
                    name: `masked.${kind}`,
                    mimeType: "application/octet-stream",
                    buffer: document,
                },
                keys: keys.toString(),
            },
        });
        expect(response.status()).toBe(200);
        expect(submissions).toBe(1);
        await page.screenshot({
            path: info.outputPath("converted-profile-result.png"),
            fullPage: true,
        });
    });

test("DOCX: mode switches preserve unsaved profile draft and the separately applied review", async ({
    page,
}) => {
    await upload(page, "docx");
    await only(page, "Физлица");
    async function switchMode(name: string) {
        await page.getByRole("button", { name: /Режим:.*Выберите режим/ }).click();
        await page.getByRole("menuitemradio", { name, exact: true }).click();
    }
    await switchMode("Демаскировка");
    await switchMode("Маскировка");
    await expect(page.getByRole("checkbox", { name: "Физлица", exact: true })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).not.toBeChecked();
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    const accept = page.getByRole("button", {
        name: "Принять оставшиеся предложения",
        exact: true,
    });
    await expect(accept).toBeEnabled();
    await accept.click();
    const output = page.getByRole("button", { name: /^Только DOCX/ });
    await expect(output).toBeEnabled();
    await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
    await only(page, "СНИЛС");
    await switchMode("Демаскировка");
    await switchMode("Маскировка");
    await expect(output).toBeEnabled();
    await expect(page.getByText(/Профиль:.*Категорий: 1/)).toBeVisible();
    await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "СНИЛС", exact: true })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Физлица", exact: true })).not.toBeChecked();
});

test("profiles: keyboard activation selects templates and toggles attributes", async ({ page }) => {
    await upload(page, "docx");
    const preset = page.getByRole("button", { name: /^Публичное размещение/ });
    await preset.focus();
    await page.keyboard.press("Enter");
    await expect(preset).toHaveAttribute("aria-pressed", "true");
    const amount = page.getByRole("checkbox", { name: "Суммы", exact: true });
    await amount.focus();
    await page.keyboard.press("Space");
    await expect(amount).not.toBeChecked();
    await expect(page.getByText("Изменено вручную", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Сбросить к профилю", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(amount).toBeChecked();
    await expect(page.getByText("По профилю", { exact: true })).toBeVisible();
});
