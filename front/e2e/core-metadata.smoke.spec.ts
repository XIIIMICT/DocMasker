import { readFile, writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

const AUTHOR = "Синтетический автор Альфа",
    EDITOR = "Синтетический редактор Бета";
const profiles = [
    "Передача в нейросеть",
    "Передача третьим лицам",
    "Публичное размещение",
    "Пользовательский тест",
];
async function core(bytes: Buffer) {
    const zip = await JSZip.loadAsync(bytes);
    const xml = await zip.file("docProps/core.xml")!.async("string");
    // Prefix-independent QName lookup in the real browser XML parser.
    return { xml, zip };
}
for (const kind of ["docx", "xlsx"] as const)
    for (const amounts of [false, true])
        test(`${kind}: all profiles, amounts=${amounts}, actual metadata/YAML downloads and foreign-key refusal`, async ({
            context,
            page,
        }, info) => {
            test.setTimeout(240000);
            test.skip(
                process.env.AUTH_ACCESS_MODE !== "temporary",
                "Requires isolated local entry",
            );
            const entered = await context.request.post("/api/auth/temporary", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                maxRedirects: 0,
            });
            expect(entered.status()).toBe(303);
            await page.goto("/");
            await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
            await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
            const original = await readFile(
                new URL(`./fixtures/core-metadata.${kind}`, import.meta.url),
            );
            await page.setInputFiles(`input[type=file][accept*=".${kind}"]`, {
                name: `synthetic-metadata.${kind}`,
                mimeType: "application/octet-stream",
                buffer: original,
            });
            let latest: any, previousKeys: Buffer | undefined;
            page.on("response", async (response) => {
                if (!response.ok()) return;
                try {
                    const path = new URL(response.url()).pathname;
                    if (path === "/api/review-docx" || path === "/api/review-xlsx") {
                        if (response.status() === 200) {
                            const data = await response.json();
                            if (data.analysis) latest = data;
                        }
                    } else if (/^\/api\/jobs\/[^/]+\/result$/.test(path)) {
                        const z = await JSZip.loadAsync(await response.body());
                        const f = z.file("review.json");
                        if (f) latest = JSON.parse(await f.async("string"));
                    }
                } catch {
                    /* Other result archives are not analysis responses. */
                }
            });
            for (const [index, name] of profiles.entries()) {
                if (index)
                    await page
                        .getByRole("button", { name: "Изменить профиль", exact: true })
                        .click();
                if (index < 3)
                    await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
                else {
                    await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
                    await page.getByText("Физлица", { exact: true }).click();
                }
                const check = page.getByRole("checkbox", { name: "Суммы", exact: true });
                if ((await check.isChecked()) !== amounts)
                    await page.getByText("Суммы", { exact: true }).click();
                if (index === 3) {
                    await page
                        .getByRole("button", { name: "Сохранить как новый профиль", exact: true })
                        .click();
                    await page
                        .getByRole("textbox", { name: "Название профиля", exact: true })
                        .fill(name);
                    await page
                        .getByRole("button", { name: "Сохранить профиль", exact: true })
                        .click();
                }
                latest = null;
                await page
                    .getByRole("button", {
                        name: index ? "Повторить анализ" : "Начать анализ",
                        exact: true,
                    })
                    .click();
                await expect
                    .poll(() => latest?.analysis?.selected_types.includes("amount"), {
                        timeout: 60000,
                    })
                    .toBe(amounts);
                const accept = page.getByRole("button", {
                    name:
                        kind === "docx"
                            ? "Принять оставшиеся предложения"
                            : "Принять все оставшиеся",
                    exact: true,
                });
                await expect(accept).toBeEnabled({ timeout: 30000 });
                await accept.click();
                if (kind === "xlsx" && amounts) {
                    await page.getByRole("button", { name: "Поиск сумм", exact: true }).click();
                    expect(latest.money_review.candidates.length).toBeGreaterThan(0);
                    for (const item of latest.money_review.candidates)
                        await page
                            .locator(`[data-money-id="${item.id}"]`)
                            .getByRole("button", { name: "Подтвердить", exact: true })
                            .click();
                    const plan = page.getByLabel("План экспорта сумм", { exact: true });
                    await expect(plan).toContainText("План подготовлен", { timeout: 30000 });
                    await plan
                        .getByRole("button", { name: "Посмотреть изменения и предупреждения" })
                        .click();
                    const dialog = page.getByRole("dialog", {
                        name: "Изменения расчётов и диаграмм",
                    });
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
                const button = page.getByRole("button", {
                    name: new RegExp(`^Только ${kind.toUpperCase()}`),
                });
                await expect(button).toBeEnabled({ timeout: 30000 });
                const documentEvent = page.waitForEvent("download");
                await button.click();
                const document = await readFile((await (await documentEvent).path())!);
                const keyEvent = page.waitForEvent("download");
                await page.getByRole("button", { name: /^Только ключи/ }).click();
                const keys = await readFile((await (await keyEvent).path())!);
                expect(keys.toString()).toContain("# core-properties-recovery-v1 ");
                const masked = await core(document);
                const fields = await page.evaluate((xml) => {
                    const d = new DOMParser().parseFromString(xml, "application/xml");
                    return [
                        d.getElementsByTagNameNS("http://purl.org/dc/elements/1.1/", "creator")[0]
                            ?.textContent,
                        d.getElementsByTagNameNS(
                            "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
                            "lastModifiedBy",
                        )[0]?.textContent,
                    ];
                }, masked.xml);
                expect(fields).toEqual(["[DOC_AUTHOR]", "[DOC_LAST_MODIFIED_BY]"]);
                const restored = await context.request.post("/api/unmask-file", {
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
                expect(restored.status()).toBe(200);
                const z = await JSZip.loadAsync(await restored.body());
                const filename = Object.keys(z.files).find((n) => n.endsWith(`.${kind}`))!;
                const recovered = await z.file(filename)!.async("nodebuffer");
                const restoredXml = (await core(recovered)).xml;
                const restoredFields = await page.evaluate((xml) => {
                    const d = new DOMParser().parseFromString(xml, "application/xml");
                    return [
                        d.getElementsByTagNameNS("http://purl.org/dc/elements/1.1/", "creator")[0]
                            ?.textContent,
                        d.getElementsByTagNameNS(
                            "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
                            "lastModifiedBy",
                        )[0]?.textContent,
                    ];
                }, restoredXml);
                expect(restoredFields).toEqual([AUTHOR, EDITOR]);
                // Missing metadata and a valid key from a different variant both fail before returning a file.
                for (const foreign of [
                    Buffer.from("Физлица:\n  - Другой синтетический автор\n"),
                    previousKeys,
                ].filter(Boolean) as Buffer[]) {
                    const denied = await context.request.post("/api/unmask-file", {
                        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                        multipart: {
                            file: {
                                name: `masked.${kind}`,
                                mimeType: "application/octet-stream",
                                buffer: document,
                            },
                            keys: foreign.toString(),
                        },
                    });
                    expect(denied.status()).toBe(422);
                    expect(denied.headers()["content-type"]).toContain("application/json");
                }
                for (const [suffix, bytes] of [
                    [kind, document],
                    ["yaml", keys],
                    [`restored.${kind}`, recovered],
                ] as const)
                    await writeFile(info.outputPath(`${index}-${amounts}.${suffix}`), bytes);
                previousKeys = keys;
            }
            expect(
                await readFile(new URL(`./fixtures/core-metadata.${kind}`, import.meta.url)),
            ).toEqual(original);
        });

for (const kind of ["docx", "xlsx"] as const)
    test(`${kind}: metadata-only keys enable real UI restoration and download`, async ({
        context,
        page,
    }, info) => {
        test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires isolated local entry");
        const entered = await context.request.post("/api/auth/temporary", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            maxRedirects: 0,
        });
        expect(entered.status()).toBe(303);
        const source = await JSZip.loadAsync(
            await readFile(new URL(`./fixtures/core-metadata.${kind}`, import.meta.url)),
        );
        if (kind === "docx")
            source.file(
                "word/document.xml",
                '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Обычный текст.</w:t></w:r></w:p></w:body></w:document>',
            );
        else
            for (const name of Object.keys(source.files).filter((n) =>
                /^xl\/worksheets\/sheet\d+\.xml$/.test(n),
            )) {
                const xml = await source.file(name)!.async("string");
                source.file(
                    name,
                    xml.replace(
                        /<sheetData\b[^>]*>[\s\S]*?<\/sheetData>/,
                        '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Обычный текст.</t></is></c></row></sheetData>',
                    ),
                );
            }
        const maskedResponse = await context.request.post("/api/mask-file", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            multipart: {
                file: {
                    name: `metadata-only.${kind}`,
                    mimeType: "application/octet-stream",
                    buffer: await source.generateAsync({ type: "nodebuffer" }),
                },
            },
        });
        expect(maskedResponse.status()).toBe(200);
        const bundle = await JSZip.loadAsync(await maskedResponse.body());
        const filename = Object.keys(bundle.files).find((n) => n.endsWith(`.${kind}`))!;
        const keyname = Object.keys(bundle.files).find((n) => n.endsWith(".yaml"))!;
        const masked = await bundle.file(filename)!.async("nodebuffer");
        const keys = await bundle.file(keyname)!.async("string");
        expect(keys).toContain("# core-properties-recovery-v1 ");
        expect(keys).not.toMatch(/^(?:Физлица|Организации|Суммы):/m);
        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await page.getByRole("button", { name: /Режим:/ }).focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).focus();
        await page.keyboard.press("Enter");
        await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
        await page.setInputFiles(`input[type=file][accept*=".${kind}"]`, {
            name: filename,
            mimeType: "application/octet-stream",
            buffer: masked,
        });
        await page.getByRole("tab", { name: "Ключи демаскировки", exact: true }).click();
        await page.getByRole("textbox", { name: "Ключи демаскировки" }).fill(keys);
        const restore = page.getByRole("button", { name: "Восстановить данные", exact: true });
        await expect(restore).toBeEnabled();
        await restore.click();
        const download = page.getByRole("button", { name: "Скачать файл", exact: true });
        await expect(download).toBeEnabled({ timeout: 30000 });
        const event = page.waitForEvent("download");
        await download.click();
        const recovered = await readFile((await (await event).path())!);
        const xml = (await core(recovered)).xml;
        expect(xml).toContain(AUTHOR);
        expect(xml).toContain(EDITOR);
        expect(xml).not.toContain("[DOC_AUTHOR]");
        await writeFile(info.outputPath(`metadata-only-restored.${kind}`), recovered);
    });
