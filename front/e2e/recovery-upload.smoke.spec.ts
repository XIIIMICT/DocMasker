import { readFile, writeFile } from "node:fs/promises";

import { expect, test, type Locator, type Page } from "@playwright/test";
import JSZip from "jszip";

type Upload = { name: string; mimeType: string; buffer: Buffer };
const picker = (page: Page) => page.locator('input[type=file][accept*=".docx"]');

async function drop(page: Page, target: Locator, files: Upload[]) {
    const dataTransfer = await page.evaluateHandle(
        (files) => {
            const data = new DataTransfer();
            for (const file of files)
                data.items.add(
                    new File([Uint8Array.from(file.bytes)], file.name, { type: file.mimeType }),
                );
            return data;
        },
        files.map((file) => ({
            name: file.name,
            mimeType: file.mimeType,
            bytes: [...file.buffer],
        })),
    );
    await target.dispatchEvent("dragenter", { dataTransfer });
    await target.dispatchEvent("dragover", { dataTransfer });
    await target.dispatchEvent("drop", { dataTransfer });
}

async function download(page: Page, button: Locator) {
    await expect(button).toBeEnabled({ timeout: 60000 });
    const promise = page.waitForEvent("download", { timeout: 30000 });
    await button.click();
    return readFile((await (await promise).path())!);
}

test.beforeEach(async ({ context, page }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires isolated synthetic stand");
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
});

test("text/TXT and manual YAML, busy/nested/invalid drops, mode drafts and help remain usable", async ({
    page,
}, info) => {
    test.setTimeout(90000);
    await page.getByRole("button", { name: "Инструкция", exact: true }).click();
    await expect(page.getByText(/PDF по умолчанию необратим, без ключей/)).toBeVisible();
    await expect(page.getByText(/Его YAML содержит скрытые изображения/)).toBeVisible();
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page
        .getByRole("textbox", { name: "Данные для маскировки", exact: true })
        .fill("Сохранённый учебный черновик");
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Word / Excel / PDF", exact: true })).toBeVisible();
    await expect(
        page.getByText("Документ и YAML либо ZIP с одной или несколькими парами"),
    ).toBeVisible();
    const text = "[ORGANIZATION_1]";
    const key = "Организации:\n  - Учебная организация\n";
    const files = [
        { name: "masked.txt", mimeType: "text/plain", buffer: Buffer.from(text) },
        { name: "own.yml", mimeType: "application/yaml", buffer: Buffer.from(key) },
    ];
    await drop(page, page.locator(".recovery-upload-summary p").first(), files);
    await expect(
        page.getByRole("button", { name: "Восстановить данные", exact: true }),
    ).toBeEnabled();
    // Both mode drafts and the single mounted PDF recovery owner survive presentation changes.
    await page.getByRole("button", { name: /Режим: Демаскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Маскировка", exact: true }).click();
    await expect(
        page.getByRole("textbox", { name: "Данные для маскировки", exact: true }),
    ).toHaveValue("Сохранённый учебный черновик");
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
    expect(await page.locator('[data-testid="pdf-recovery"]').count()).toBe(1);
    await expect(
        page.getByRole("textbox", { name: "Данные для демаскировки", exact: true }),
    ).toHaveValue(text);
    let release!: () => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
        started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route("**/api/unmask", async (route) => {
        const response = await route.fetch();
        started();
        await gate;
        await route.fulfill({ response });
    });
    await page.getByRole("button", { name: "Восстановить данные", exact: true }).click();
    await ready;
    await drop(page, page.locator(".recovery-upload-summary p").first(), [
        {
            name: "wrong.exe",
            mimeType: "application/octet-stream",
            buffer: Buffer.from("synthetic"),
        },
    ]);
    await expect(page.getByRole("textbox", { name: "Ошибка", exact: true })).toHaveValue(
        /Дождитесь/,
    );
    release();
    const restored = await download(
        page,
        page.getByRole("button", { name: "Скачать файл", exact: true }),
    );
    expect(restored.toString()).toBe("Учебная организация");
    await writeFile(info.outputPath("restored.txt"), restored);
    await page.unroute("**/api/unmask");
    await drop(page, page.getByRole("textbox", { name: "Данные для демаскировки", exact: true }), [
        {
            name: "wrong.exe",
            mimeType: "application/octet-stream",
            buffer: Buffer.from("synthetic"),
        },
    ]);
    await expect(page.getByRole("textbox", { name: "Ошибка", exact: true })).toBeVisible();
    await expect(
        page.getByRole("textbox", { name: "Данные для демаскировки", exact: true }),
    ).toHaveValue(text);
    expect(new URL(page.url()).pathname).toBe("/");
    await page.getByRole("button", { name: "Очистить", exact: true }).click();
    await page.getByRole("textbox", { name: "Данные для демаскировки", exact: true }).fill(text);
    await page.getByRole("tab", { name: "Ключи демаскировки", exact: true }).click();
    await page.getByRole("textbox", { name: "Ключи демаскировки", exact: true }).fill(key);
    await page.getByRole("button", { name: "Восстановить данные", exact: true }).click();
    expect(
        (
            await download(page, page.getByRole("button", { name: "Скачать файл", exact: true }))
        ).toString(),
    ).toBe("Учебная организация");
    for (const theme of ["Светлая", "Тёмная"]) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole("tab", { name: theme, exact: true }).click();
        for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: 900 });
            await expect(
                page.getByRole("button", { name: "Документ и YAML или ZIP-комплект", exact: true }),
            ).toBeVisible();
            await expect
                .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
                .toBe(true);
            await page.screenshot({
                path: info.outputPath(`recovery-${theme}-${width}.png`),
                fullPage: false,
            });
        }
    }
});

for (const kind of ["docx", "xlsx"] as const)
    test(`${kind}: actual masked pair/ZIP picker and nested drop restore exact own artifact`, async ({
        page,
        context,
    }, info) => {
        test.setTimeout(180000);
        const source = await readFile(
            new URL(
                `./fixtures/${kind === "docx" ? "review-attributes.docx" : "xlsx-money-simple-cycle.xlsx"}`,
                import.meta.url,
            ),
        );
        await writeFile(info.outputPath(`source.${kind}`), source);
        // Drop directly over the textarea, not a pure hook call or only the outer div.
        await drop(
            page,
            page.getByRole("textbox", { name: "Данные для маскировки", exact: true }),
            [{ name: `synthetic.${kind}`, mimeType: "application/octet-stream", buffer: source }],
        );
        await expect(
            page.getByRole("heading", { name: "Профиль маскирования", exact: true }),
        ).toBeVisible();
        if (kind === "xlsx")
            await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
        await page.getByText("Суммы", { exact: true }).click();
        await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
        if (kind === "docx") {
            const accept = page.getByRole("button", {
                name: "Принять оставшиеся предложения",
                exact: true,
            });
            await expect(accept).toBeEnabled({ timeout: 60000 });
            await accept.click();
        } else {
            await page.getByRole("button", { name: "Поиск сумм", exact: true }).click();
            const cards = page.locator("[data-money-id]");
            await expect(cards.first()).toBeVisible({ timeout: 60000 });
            const all = await cards.all();
            expect(all.length).toBeGreaterThan(1);
            // Only one equal-valued occurrence is accepted, the others stay independent.
            await all[0]!.getByRole("button", { name: "Подтвердить", exact: true }).click();
            for (const card of all.slice(1))
                await card.getByRole("button", { name: "Отклонить", exact: true }).click();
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
        const masked = await download(
            page,
            page.getByRole("button", { name: new RegExp(`^Только ${kind.toUpperCase()}`) }),
        );
        const keys = await download(page, page.getByRole("button", { name: /^Только ключи/ }));
        const archive = await download(
            page,
            page.getByRole("button", {
                name: new RegExp(String.raw`^${kind.toUpperCase()} \+ ключи в ZIP`),
            }),
        );
        await writeFile(info.outputPath(`masked.${kind}`), masked);
        await writeFile(info.outputPath("keys.yaml"), keys);
        await writeFile(info.outputPath("bundle.zip"), archive);
        await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
        await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
        expect(await page.locator('input[type="file"]').count()).toBe(1);
        await expect(picker(page)).toHaveAttribute("multiple", "");
        const pair = [
            {
                name: `renamed-document.${kind}`,
                mimeType: "application/octet-stream",
                buffer: masked,
            },
            { name: "different-basename.yml", mimeType: "application/yaml", buffer: keys },
        ];
        const packed = [
            { name: "renamed-bundle.zip", mimeType: "application/zip", buffer: archive },
        ];
        for (const method of ["pair-picker", "pair-drop", "zip-picker", "zip-drop"]) {
            if (method !== "pair-picker")
                await page.getByRole("button", { name: "Очистить", exact: true }).click();
            const files = method.startsWith("pair") ? pair : packed;
            if (method.endsWith("picker")) await picker(page).setInputFiles(files);
            else {
                // The YAML textarea used to swallow this drop and call a second handler.
                await page.getByRole("tab", { name: "Ключи демаскировки", exact: true }).click();
                await drop(
                    page,
                    page.getByRole("textbox", { name: "Ключи демаскировки", exact: true }),
                    files,
                );
            }
            const restore = page.getByRole("button", { name: "Восстановить данные", exact: true });
            await expect(restore).toBeEnabled();
            await expect(page.locator(".recovery-upload-summary")).toContainText(
                method.startsWith("pair") ? `renamed-document.${kind}` : ".zip",
            );
            await restore.click();
            const restored = await download(
                page,
                page.getByRole("button", { name: "Скачать файл", exact: true }),
            );
            await writeFile(info.outputPath(`${method}-restored.${kind}`), restored);
            // Compare package text/metadata here; the independent openpyxl check validates XLSX types/styles too.
            const before = await JSZip.loadAsync(source);
            const after = await JSZip.loadAsync(restored);
            if (kind === "docx") {
                const text = (xml: string) =>
                    [...xml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)]
                        .map((match) => match[1])
                        .join("")
                        .replace(/&#(\d+);/g, (_, value) => String.fromCodePoint(Number(value)));
                expect(text(await after.file("word/document.xml")!.async("string"))).toBe(
                    text(await before.file("word/document.xml")!.async("string")),
                );
            }
            for (const tag of ["dc:creator", "cp:lastModifiedBy"]) {
                const value = async (zip: JSZip) =>
                    (await zip.file("docProps/core.xml")!.async("string")).match(
                        new RegExp(`<${tag}[^>]*>([^<]*)<\\/${tag}>`),
                    )?.[1] ?? "";
                expect(await value(after)).toBe(await value(before));
            }
            await page.screenshot({ path: info.outputPath(`${method}.png`), fullPage: false });
        }
        // Reject new incomplete/invalid input atomically while the existing pair stays loaded.
        const readyName = await page.locator(".recovery-upload-summary").textContent();
        const oversized = Buffer.from(archive);
        const directory = oversized.indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
        oversized.writeUInt32LE(128 * 1024 ** 2 + 1, directory + 24);
        for (const files of [
            [pair[0]!],
            [pair[0]!, { ...pair[0]!, name: `ambiguous.${kind}` }],
            [{ name: "broken.zip", mimeType: "application/zip", buffer: Buffer.from("invalid") }],
            [{ name: "oversized-member.zip", mimeType: "application/zip", buffer: oversized }],
        ]) {
            await picker(page).setInputFiles(files);
            await expect(page.getByRole("textbox", { name: "Ошибка", exact: true })).toBeVisible();
            expect(await page.locator(".recovery-upload-summary").textContent()).toBe(readyName);
            expect(new URL(page.url()).pathname).toBe("/");
        }
        // A real foreign YAML with the SAME name still reaches authoritative server binding checks.
        const foreign = await context.request.post("/api/mask-file", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            multipart: {
                file: {
                    name: `foreign.${kind}`,
                    mimeType: "application/octet-stream",
                    buffer: await readFile(
                        new URL(`./fixtures/core-metadata.${kind}`, import.meta.url),
                    ),
                },
            },
        });
        expect(foreign.status()).toBe(200);
        const foreignZip = await JSZip.loadAsync(await foreign.body());
        const foreignKey = Object.values(foreignZip.files).find((file) =>
            /\.yaml$/i.test(file.name),
        )!;
        await picker(page).setInputFiles([
            pair[0]!,
            {
                name: "renamed-document.yaml",
                mimeType: "application/yaml",
                buffer: Buffer.from(await foreignKey.async("uint8array")),
            },
        ]);
        const refused = page.waitForResponse((response) =>
            response.url().endsWith("/api/unmask-file"),
        );
        await page.getByRole("button", { name: "Восстановить данные", exact: true }).click();
        expect((await refused).status()).toBe(422);
        await expect(page.getByRole("textbox", { name: "Ошибка", exact: true })).toBeVisible();
        await expect(page.locator(".recovery-upload-summary")).not.toContainText(
            "Проверяем комплект",
        );
        await expect(
            page.getByRole("button", { name: "Скачать файл", exact: true }),
        ).toBeDisabled();
    });
