import { readFile, writeFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";

type Kind = "docx" | "xlsx";
async function upload(page: Page, kind: Kind) {
    await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
    const buffer = await readFile(new URL(`./fixtures/review-attributes.${kind}`, import.meta.url));
    await page.setInputFiles(`input[type="file"][accept*=".${kind}"]`, {
        name: `synthetic.${kind}`,
        mimeType:
            kind === "docx"
                ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer,
    });
    await expect(page.getByRole("checkbox", { name: "Физлица", exact: true })).toBeChecked();
}
async function choose(page: Page, titles: string[]) {
    await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
    for (const title of titles) await page.getByText(title, { exact: true }).click();
}
async function analyze(page: Page, kind: Kind) {
    const response = page.waitForResponse((response) =>
        response.url().endsWith(kind === "docx" ? "/api/review-docx" : "/api/review-xlsx"),
    );
    await page
        .getByRole("button", {
            name: /^(Начать анализ|Повторить анализ)$/,
        })
        .click();
    const result = await response;
    expect(result.ok()).toBe(true);
    let payload = await result.json();
    if (result.status() === 202) {
        const ready = await page.waitForResponse((response) =>
            /\/api\/jobs\/[^/]+\/result$/.test(new URL(response.url()).pathname),
        );
        const archive = await JSZip.loadAsync(await ready.body());
        payload = JSON.parse(await archive.file("review.json")!.async("string"));
    }
    await expect(page.getByRole("tab", { name: "Шаг 2", exact: true })).toBeEnabled();
    return payload;
}

test.beforeEach(async ({ context, page }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires the local temporary entry");
    const entered = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(entered.status()).toBe(303);
    await page.addLocatorHandler(
        page.getByRole("button", { name: "Закрыть инструкцию" }),
        async () => {
            await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        },
    );
    await page.goto("/");
});

for (const kind of ["docx", "xlsx"] as const) {
    test(`${kind}: server presets, explicit empty set and exact custom analysis`, async ({
        page,
    }, testInfo) => {
        await upload(page, kind);
        await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).not.toBeChecked();
        await page.getByRole("button", { name: "Выбрать всё", exact: true }).click();
        await expect(
            page.getByRole("checkbox", { name: "Организации", exact: true }),
        ).toBeChecked();
        await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).toBeChecked();
        if (kind === "xlsx") {
            await expect(
                page.getByText("Названия листов Excel не проверяются и не меняются."),
            ).toBeVisible();
        }
        await page.getByRole("button", { name: "Сбросить к профилю", exact: true }).click();
        await expect(
            page.getByRole("checkbox", { name: "Организации", exact: true }),
        ).toBeChecked();
        await choose(page, ["Физлица", "Адреса", "СНИЛС", "Паспорт РФ"]);
        await expect(
            page.getByRole("checkbox", { name: "Организации", exact: true }),
        ).not.toBeChecked();
        await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).not.toBeChecked();
        await choose(page, []);
        await expect(
            page.getByRole("button", {
                name: "Начать анализ",
                exact: true,
            }),
        ).toBeDisabled();
        await expect(
            page.getByText("Выберите хотя бы один атрибут, чтобы начать анализ."),
        ).toBeVisible();
        await choose(page, ["Физлица", "СНИЛС"]);
        await page.screenshot({
            path: testInfo.outputPath("attribute-selection.png"),
            fullPage: true,
        });
        const payload = await analyze(page, kind);
        expect(payload.analysis.selected_types).toEqual(["person", "snils"]);
        expect(new Set(payload.proposals.map((item: { label: string }) => item.label))).toEqual(
            new Set(["person", "snils"]),
        );
    });

    test(`${kind}: two variants use one original, separate actual downloads and matching restoration keys`, async ({
        page,
        context,
    }, testInfo) => {
        test.setTimeout(90_000);
        await upload(page, kind);
        const downloads: { document: Buffer; keys: Buffer }[] = [];
        for (const [index, title] of ["Физлица", "СНИЛС"].entries()) {
            await choose(page, [title]);
            const payload = await analyze(page, kind);
            expect(payload.analysis.selected_types).toEqual([index === 0 ? "person" : "snils"]);
            const accept = page.getByRole("button", {
                name: kind === "docx" ? "Принять оставшиеся предложения" : "Принять все оставшиеся",
                exact: true,
            });
            await expect(accept).toBeEnabled();
            await accept.click();
            const documentAction = page.getByRole("button", {
                name: new RegExp(`^Только ${kind.toUpperCase()}`),
            });
            await expect(documentAction).toBeEnabled();
            if (kind === "xlsx") {
                await expect(
                    page.getByText(
                        "YAML содержит исходные данные для восстановления. Не передавайте его вместе с замаскированным XLSX",
                    ),
                ).toBeVisible();
            }
            await expect(page.getByLabel("Применённые типы", { exact: true })).toContainText(
                `${title} — 1`,
            );
            const documentEvent = page.waitForEvent("download");
            await documentAction.click();
            const documentFile = await documentEvent;
            const keyEvent = page.waitForEvent("download");
            await page.getByRole("button", { name: /^Только ключи/ }).click();
            const keyFile = await keyEvent;
            const document = await readFile((await documentFile.path())!);
            const keys = await readFile((await keyFile.path())!);
            expect(keys.toString()).toContain("# review-variant-v1 ");
            expect(keys.toString()).not.toContain(index === 0 ? "СНИЛС:" : "Физлица:");
            await writeFile(testInfo.outputPath(`variant-${index}.${kind}`), document);
            await writeFile(testInfo.outputPath(`variant-${index}.yaml`), keys);
            downloads.push({ document, keys });
            if (kind === "xlsx")
                await expect(page.locator(".xlsx-review__silurus-viewer")).toHaveAttribute(
                    "aria-busy",
                    "false",
                    { timeout: 20_000 },
                );
            await page.screenshot({
                path: testInfo.outputPath(`variant-${index}.png`),
                fullPage: true,
            });
            await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
            await expect(
                page.getByRole("checkbox", { name: "Физлица", exact: true }),
            ).toBeVisible();
        }
        expect(downloads[0].document.equals(downloads[1].document)).toBe(false);
        for (const [index, item] of downloads.entries()) {
            const restored = await context.request.post("/api/unmask-file", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                multipart: {
                    file: {
                        name: `variant.${kind}`,
                        mimeType: "application/octet-stream",
                        buffer: item.document,
                    },
                    keys: item.keys.toString(),
                },
            });
            expect(restored.status()).toBe(200);
            const archive = await JSZip.loadAsync(await restored.body());
            const restoredName = Object.keys(archive.files).find((name) =>
                name.endsWith(`.${kind}`),
            )!;
            await writeFile(
                testInfo.outputPath(`restored-${index}.${kind}`),
                await archive.file(restoredName)!.async("nodebuffer"),
            );
            const foreign = await context.request.post("/api/unmask-file", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                multipart: {
                    file: {
                        name: `variant.${kind}`,
                        mimeType: "application/octet-stream",
                        buffer: item.document,
                    },
                    keys: downloads[1 - index].keys.toString(),
                },
            });
            expect(foreign.status()).toBe(422);
        }
    });

    test(`${kind}: disabling an accepted type excludes its masks and keys`, async ({
        page,
    }, testInfo) => {
        await upload(page, kind);
        await choose(page, ["Физлица", "СНИЛС"]);
        await analyze(page, kind);
        const card = page
            .locator(kind === "docx" ? ".review-card--person" : ".xlsx-review__proposal")
            .filter({ hasText: "Иванов Иван Иванович" });
        await card.getByRole("button").first().click();
        const accept = card.getByRole("button", { name: "Принять", exact: true });
        await expect(accept).toBeEnabled();
        await accept.click();
        await expect(page.getByRole("tab", { name: "Шаг 1", exact: true })).toBeEnabled();
        await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
        await choose(page, ["СНИЛС"]);
        const fresh = await analyze(page, kind);
        expect(fresh.proposals.every((p: { label: string }) => p.label === "snils")).toBe(true);
        const all = page.getByRole("button", {
            name: kind === "docx" ? "Принять оставшиеся предложения" : "Принять все оставшиеся",
            exact: true,
        });
        await expect(all).toBeEnabled();
        await all.click();
        await expect(
            page.getByRole("button", { name: new RegExp(`^Только ${kind.toUpperCase()}`) }),
        ).toBeEnabled();
        const saved = page.waitForEvent("download");
        await page.getByRole("button", { name: /^Только ключи/ }).click();
        const keys = await readFile((await (await saved).path())!);
        expect(keys.toString()).toContain("СНИЛС:");
        expect(keys.toString()).not.toContain("Физлица:");
        expect(keys.toString()).not.toContain("Иванов");
        await writeFile(testInfo.outputPath("disabled-type-keys.yaml"), keys);
    });

    test(`${kind}: attribute picker stays inside its card at narrow and wide sizes in both themes`, async ({
        page,
    }, testInfo) => {
        await upload(page, kind);
        await page.getByRole("button", { name: "Выбрать всё", exact: true }).click();
        const picker = page.getByRole("region", { name: "Профиль маскирования", exact: true });
        for (const theme of ["Тёмная", "Светлая"]) {
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.getByRole("tab", { name: theme, exact: true }).click();
            for (const width of [1440, 1024, 390]) {
                await page.setViewportSize({ width, height: 900 });
                await expect(picker).toBeVisible();
                await expect
                    .poll(() =>
                        picker.evaluate((element) => {
                            const card = element;
                            const bounds = card.getBoundingClientRect();
                            const found: string[] = [];
                            if (element.scrollWidth > element.clientWidth + 1)
                                found.push("picker overflows horizontally");
                            for (const label of element.querySelectorAll(
                                ".label, .description, p, button",
                            )) {
                                const rect = label.getBoundingClientRect();
                                if (rect.left < bounds.left + 12 || rect.right > bounds.right - 12)
                                    found.push("text reaches card edge");
                            }
                            if (document.documentElement.scrollWidth > window.innerWidth + 1)
                                found.push(
                                    `page overflows horizontally: ${document.documentElement.scrollWidth}/${window.innerWidth}: ` +
                                        [...document.querySelectorAll("main *, header *")]
                                            .filter((node) => {
                                                const rect = node.getBoundingClientRect();
                                                return (
                                                    rect.width > 0 &&
                                                    rect.right > window.innerWidth + 1 &&
                                                    getComputedStyle(node).position !== "absolute"
                                                );
                                            })
                                            .slice(0, 5)
                                            .map((node) => node.tagName + "." + node.className)
                                            .join(", "),
                                );
                            return found;
                        }),
                    )
                    .toEqual([]);
                await page.screenshot({
                    path: testInfo.outputPath(
                        `${width}-${theme === "Тёмная" ? "dark" : "light"}.png`,
                    ),
                    animations: "disabled",
                });
            }
        }
    });

    test(`${kind}: a delayed analysis cannot overwrite a changed type selection`, async ({
        page,
    }) => {
        await upload(page, kind);
        await choose(page, ["Физлица"]);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let captured!: () => void;
        const received = new Promise<void>((resolve) => {
            captured = resolve;
        });
        const target = kind === "docx" ? "**/api/review-docx" : /\/api\/jobs\/[^/]+\/result$/;
        await page.route(
            target,
            async (route) => {
                const response = await route.fetch();
                captured();
                await gate;
                await route.fulfill({ response }).catch(() => {});
            },
            { times: 1 },
        );
        try {
            await page
                .getByRole("button", {
                    name: "Начать анализ",
                    exact: true,
                })
                .click();
            await received;
            // While a job runs the profile is locked. Only edit once its result has arrived.
            const edit = page.getByRole("button", { name: "Изменить профиль", exact: true });
            await expect(edit).toBeDisabled();
            release();
            await expect(page.getByRole("tab", { name: "Шаг 2", exact: true })).toHaveAttribute(
                "aria-selected",
                "true",
            );
            await edit.click();
            await choose(page, ["СНИЛС"]);
            await expect(page.getByRole("checkbox", { name: "СНИЛС", exact: true })).toBeChecked();
            await expect(
                page.getByRole("checkbox", { name: "Физлица", exact: true }),
            ).not.toBeChecked();
            await expect(page.getByRole("button", { name: "Повторить анализ" })).toBeEnabled();
            const payload = await analyze(page, kind);
            expect(payload.analysis.selected_types).toEqual(["snils"]);
            expect(
                payload.proposals.every((item: { label: string }) => item.label === "snils"),
            ).toBe(true);
        } finally {
            release();
        }
    });
}
