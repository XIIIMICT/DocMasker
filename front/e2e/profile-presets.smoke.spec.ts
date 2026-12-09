import { readFile, writeFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";

const presets = [
    { id: "ai", name: "Передача в нейросеть", excluded: ["amount"] },
    { id: "external", name: "Передача третьим лицам", excluded: ["organization", "amount"] },
    { id: "public", name: "Публичное размещение", excluded: [] },
];
test.beforeEach(async ({ context, page }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires local test entry");
    const response = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
});
async function checkSelection(
    page: Page,
    attributes: { id: string; title: string }[],
    excluded: string[],
) {
    for (const item of attributes) {
        const check = page.getByRole("checkbox", { name: item.title, exact: true });
        if (excluded.includes(item.id)) await expect(check).not.toBeChecked();
        else await expect(check).toBeChecked();
    }
}
for (const kind of ["docx", "xlsx"] as const)
    test(`${kind}: three distinct preset scopes, actual downloads and matching recovery`, async ({
        page,
        context,
    }, info) => {
        test.setTimeout(180000);
        const catalogue = await (
            await context.request.get(`/api/masking-profiles?format=${kind}`)
        ).json();
        let latest: any = null;
        page.on("response", async (response) => {
            try {
                if (!response.ok()) return;
                const path = new URL(response.url()).pathname;
                if (path === "/api/review-docx" || path === "/api/review-xlsx") {
                    if (response.status() === 200) {
                        const data = await response.json();
                        if (data.analysis) latest = data;
                    }
                } else if (/^\/api\/jobs\/[^/]+\/result$/.test(path)) {
                    const zip = await JSZip.loadAsync(await response.body());
                    const file = zip.file("review.json");
                    if (file) {
                        const data = JSON.parse(await file.async("string"));
                        if (data.analysis) latest = data;
                    }
                }
            } catch {
                /* Other job artifacts are unrelated to the review response. */
            }
        });
        await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
        await page.setInputFiles(`input[type=file][accept*=".${kind}"]`, {
            name: `synthetic-presets.${kind}`,
            mimeType: "application/octet-stream",
            buffer: await readFile(
                new URL(`./fixtures/review-attributes.${kind}`, import.meta.url),
            ),
        });
        for (const [index, preset] of presets.entries()) {
            if (index)
                await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
            await page.getByRole("button", { name: new RegExp(`^${preset.name}`) }).click();
            await checkSelection(page, catalogue.attributes, preset.excluded);
            latest = null;
            await page
                .getByRole("button", {
                    name: index ? "Повторить анализ" : "Начать анализ",
                    exact: true,
                })
                .click();
            await expect
                .poll(() => latest?.analysis?.profile_snapshot?.profile_id, { timeout: 60000 })
                .toBe(preset.id);
            const expected = catalogue.attributes
                .map((a: { id: string }) => a.id)
                .filter((id: string) => !preset.excluded.includes(id));
            expect(latest.analysis.selected_types).toEqual(expected);
            expect(latest.analysis.profile_snapshot.profile_version).toBe(2);
            const found = latest.proposals.map((p: { label: string }) => p.label);
            expect(found.includes("organization")).toBe(preset.id !== "external");
            if (kind === "docx") expect(found.includes("amount")).toBe(preset.id === "public");
            else expect(Boolean(latest.money_review)).toBe(preset.id === "public");
            const accept = page.getByRole("button", {
                name: kind === "docx" ? "Принять оставшиеся предложения" : "Принять все оставшиеся",
                exact: true,
            });
            await expect(accept).toBeEnabled({ timeout: 30000 });
            await accept.click();
            if (kind === "xlsx" && preset.id === "public") {
                await page.getByRole("button", { name: "Поиск сумм", exact: true }).click();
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
            const download = page.getByRole("button", {
                name: new RegExp(`^Только ${kind.toUpperCase()}`),
            });
            await expect(download).toBeEnabled({ timeout: 30000 });
            await expect(
                page.getByRole("button", { name: "Создать ещё один вариант", exact: true }),
            ).toHaveCount(0);
            const event = page.waitForEvent("download");
            await download.click();
            const bytes = await readFile((await (await event).path())!);
            const keysEvent = page.waitForEvent("download");
            await page.getByRole("button", { name: /^Только ключи/ }).click();
            const keys = await readFile((await (await keysEvent).path())!);
            expect(keys.toString().includes("Организации:")).toBe(preset.id !== "external");
            expect(keys.toString().includes("Суммы:")).toBe(preset.id === "public");
            await writeFile(info.outputPath(`${preset.id}.${kind}`), bytes);
            await writeFile(info.outputPath(`${preset.id}.yaml`), keys);
            const restored = await context.request.post("/api/unmask-file", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                multipart: {
                    file: {
                        name: `masked.${kind}`,
                        mimeType: "application/octet-stream",
                        buffer: bytes,
                    },
                    keys: keys.toString(),
                },
            });
            expect(restored.status()).toBe(200);
            const zip = await JSZip.loadAsync(await restored.body());
            const name = Object.keys(zip.files).find((name) => name.endsWith(`.${kind}`))!;
            await writeFile(
                info.outputPath(`${preset.id}-restored.${kind}`),
                await zip.file(name)!.async("nodebuffer"),
            );
            await page.screenshot({
                path: info.outputPath(`${preset.id}-result.png`),
                fullPage: true,
            });
        }
    });

test("PDF: each preset controls real OCR candidates and irreversible PDF output", async ({
    page,
    context,
}, info) => {
    test.setTimeout(240000);
    const path = process.env.PDF_OCR_ATTRIBUTES_FILE;
    test.skip(!path, "Set the synthetic all-type scan");
    const catalogue = await (await context.request.get("/api/masking-profiles?format=pdf")).json();
    let latest: any = null;
    let reviewJob = "";
    page.on("response", async (r) => {
        if (r.ok() && /^\/api\/pdf-review\/[^/]+$/.test(new URL(r.url()).pathname)) {
            latest = await r.json();
            reviewJob = new URL(r.url()).pathname.split("/").at(-1)!;
        }
    });
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "synthetic-presets.pdf",
        mimeType: "application/pdf",
        buffer: await readFile(path!),
    });
    for (const [index, preset] of presets.entries()) {
        if (index)
            await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
        await page.getByRole("button", { name: new RegExp(`^${preset.name}`) }).click();
        await checkSelection(page, catalogue.attributes, preset.excluded);
        latest = null;
        await page
            .getByRole("button", {
                name: index ? "Повторить анализ" : "Начать анализ",
                exact: true,
            })
            .click();
        await expect
            .poll(() => latest?.profile_snapshot?.profile_id, { timeout: 120000 })
            .toBe(preset.id);
        const items = latest.pages.flatMap((p: any) => p.candidates);
        expect(items).toHaveLength(11 - preset.excluded.length);
        expect(items.some((item: any) => item.label === "organization")).toBe(
            preset.id !== "external",
        );
        expect(items.some((item: any) => item.label === "amount")).toBe(preset.id === "public");
        expect(items.every((item: any) => item.decision === "pending")).toBe(true);
        for (const item of items) {
            const accept = page
                .getByTestId(`pdf-card-${item.id}`)
                .getByRole("button", { name: "Принять", exact: true });
            await expect(accept).toBeEnabled();
            await accept.click();
        }
        await page.getByRole("button", { name: "Сформировать PDF", exact: true }).click();
        const download = page.getByRole("button", { name: "Скачать PDF", exact: true });
        await expect(download).toBeEnabled({ timeout: 30000 });
        await expect(
            page.getByRole("button", { name: "Создать ещё один вариант", exact: true }),
        ).toHaveCount(0);
        const event = page.waitForEvent("download");
        await download.click();
        await (await event).saveAs(info.outputPath(`${preset.id}.pdf`));
        await writeFile(info.outputPath(`${preset.id}-review.json`), JSON.stringify(latest));
        const source = await context.request.get(`/api/pdf-review/${reviewJob}/pages/1`);
        expect(source.status()).toBe(200);
        await writeFile(info.outputPath(`${preset.id}-source.png`), await source.body());
        await page.screenshot({ path: info.outputPath(`${preset.id}-result.png`), fullPage: true });
    }
});
