import { readFile, writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

type Candidate = { id: string; sheet: string; cell: string; text: string };
const cases = [
    {
        name: "simple",
        fixture: "xlsx-money-simple-cycle.xlsx",
        choose: (c: Candidate) =>
            c.sheet === "Примеры" &&
            (["B2", "B3", "B4", "A5"].includes(c.cell) ||
                (c.cell === "A6" && c.text.startsWith("100"))),
    },
    {
        name: "summary-100",
        fixture: "xlsx-money-summary.xlsx",
        choose: (c: Candidate) =>
            ["РОСХИМ", "РХИТ", "КУЧУКСУЛЬФАТ"].includes(c.sheet) && ["J7", "M7"].includes(c.cell),
    },
    {
        name: "cached-summary",
        fixture: "xlsx-money-cached-summary.xlsx",
        choose: (c: Candidate) => c.sheet === "Данные" && c.cell === "A2",
    },
];

for (const example of cases) {
    test(`Excel money full cycle: ${example.name}, real XLSX and YAML downloads and recovery`, async ({
        context,
        page,
    }, testInfo) => {
        test.setTimeout(180_000);
        page.setDefaultTimeout(20_000);
        test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires local test entry");
        await page.addLocatorHandler(
            page.getByRole("button", { name: "Закрыть инструкцию" }),
            async () => {
                await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
            },
        );
        const entered = await context.request.post("/api/auth/temporary", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            maxRedirects: 0,
        });
        expect(entered.status()).toBe(303);
        await page.goto("/");
        await page.getByRole("tab", { name: /Excel/ }).click();
        const before = await readFile(new URL(`./fixtures/${example.fixture}`, import.meta.url));
        await page.setInputFiles('input[type="file"][accept*=".xlsx"]', {
            name: example.fixture,
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            buffer: before,
        });
        await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).not.toBeChecked();
        await page.getByText("Суммы", { exact: true }).click();
        await expect(page.getByRole("checkbox", { name: "Суммы", exact: true })).toBeChecked();
        const analysis = page.waitForResponse((response) =>
            /\/api\/jobs\/[^/]+\/result$/.test(new URL(response.url()).pathname),
        );
        await page.getByRole("button", { name: "Начать проверку предложений" }).click();
        const reportZip = await JSZip.loadAsync(await (await analysis).body());
        const report = JSON.parse(await reportZip.file("review.json")!.async("string")) as {
            proposals: unknown[];
            money_review: { candidates: Candidate[] };
        };
        await expect(page.getByRole("button", { name: "Поиск сумм", exact: true })).toBeVisible();
        if (report.proposals.length)
            await page.getByRole("button", { name: "Принять все оставшиеся" }).click();
        else await page.getByRole("button", { name: "Поиск сумм", exact: true }).click();
        const selected = report.money_review.candidates.filter(example.choose);
        expect(selected.length).toBeGreaterThan(0);
        const card = (id: string) => page.locator(`[data-money-id=${JSON.stringify(id)}]`);
        // Resolve open occurrences first, so repeated values cannot be accepted
        // as a group and preflight is not rerun after every rejected card.
        for (const candidate of report.money_review.candidates.filter((c) => !example.choose(c))) {
            await card(candidate.id)
                .getByRole("button", { name: "Отклонить", exact: true })
                .click();
        }
        for (const candidate of selected) {
            await card(candidate.id).getByRole("button").first().click();
            await expect(
                page.locator(
                    `[data-review-cell=${JSON.stringify(candidate.cell)}][data-review-active="true"]`,
                ),
            ).toHaveCount(1);
            await card(candidate.id)
                .getByRole("button", { name: "Подтвердить", exact: true })
                .click();
        }
        const generate = page.getByRole("button", { name: "Сформировать результат", exact: true });
        await expect(generate).toBeDisabled();
        const plan = page.getByLabel("План экспорта сумм", { exact: true });
        await expect(plan).toContainText("План подготовлен", { timeout: 30_000 });
        await plan.getByRole("button", { name: "Посмотреть изменения и предупреждения" }).click();
        const planDialog = page.getByRole("dialog", { name: "Изменения расчётов и диаграмм" });
        if (example.name !== "simple")
            await expect(planDialog).toContainText("Перестроить по открытым суммам");
        await planDialog
            .getByText("Проверил план изменений и возможные повторы", { exact: true })
            .click();
        await planDialog.getByRole("button", { name: "Готово", exact: true }).click();
        await expect(generate).toBeEnabled();
        await page.screenshot({ path: testInfo.outputPath("review.png"), fullPage: true });
        await generate.click();
        const document = page.getByRole("button", { name: /^Только XLSX/ });
        await expect(document).toBeEnabled({ timeout: 30_000 });
        await expect(page.locator(".xlsx-review__silurus-viewer")).toHaveAttribute(
            "aria-busy",
            "false",
            { timeout: 30_000 },
        );
        await page.screenshot({ path: testInfo.outputPath("result.png"), fullPage: true });
        const savedDocument = page.waitForEvent("download");
        await document.click();
        const downloaded = await savedDocument;
        await downloaded.saveAs(testInfo.outputPath("masked.xlsx"));
        const masked = await readFile((await downloaded.path())!);
        const savedKeys = page.waitForEvent("download");
        await page.getByRole("button", { name: /^Только ключи/ }).click();
        const downloadedKeys = await savedKeys;
        await downloadedKeys.saveAs(testInfo.outputPath("keys.yaml"));
        const keys = await readFile((await downloadedKeys.path())!);
        expect(keys.toString()).toContain("# xlsx-money-recovery-v1 ");
        const maskedZip = await JSZip.loadAsync(masked);
        for (const file of Object.values(maskedZip.files).filter((file) => !file.dir)) {
            const text = await file.async("string");
            expect(text).not.toContain("xlsx-money-recovery-v1");
            if (example.name === "cached-summary") {
                expect(text).not.toContain("731942.17");
                expect(text).not.toContain("732042.17");
            }
        }
        await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
        await page.getByRole("menuitemradio", { name: "Демаскировка" }).click();
        await page.getByRole("tab", { name: /Excel/ }).click();
        await page.setInputFiles('input[type="file"][accept*=".xlsx"]', {
            name: "masked.xlsx",
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            buffer: masked,
        });
        await page.setInputFiles('input[type="file"][accept*=".yaml"]', {
            name: "keys.yaml",
            mimeType: "application/x-yaml",
            buffer: keys,
        });
        await page.getByRole("button", { name: "Восстановить данные" }).click();
        await expect(page.getByText("Книга Excel восстановлена.")).toBeVisible({ timeout: 30_000 });
        const savedRestored = page.waitForEvent("download");
        await page.getByRole("button", { name: "Скачать файл", exact: true }).click();
        const restoredFile = await savedRestored;
        await restoredFile.saveAs(testInfo.outputPath("restored.xlsx"));
        await writeFile(testInfo.outputPath("before.xlsx"), before);
        const restored = await JSZip.loadAsync(await readFile((await restoredFile.path())!));
        const source = await JSZip.loadAsync(before);
        const xmlPairs = await Promise.all(
            Object.keys(source.files)
                .filter((name) => name.endsWith(".xml") || name.endsWith(".rels"))
                .map(async (name) => ({
                    name,
                    before: await source.file(name)!.async("string"),
                    after: await restored.file(name)!.async("string"),
                })),
        );
        const differences = await page.evaluate((pairs) => {
            const parser = new DOMParser();
            const S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
            const cells = (text: string) =>
                [
                    ...parser
                        .parseFromString(text, "application/xml")
                        .getElementsByTagNameNS(S, "c"),
                ].map((cell) => [
                    cell.getAttribute("r"),
                    cell.getAttribute("s"),
                    cell.getAttribute("t"),
                    cell.getElementsByTagNameNS(S, "v")[0]?.textContent,
                    cell.getElementsByTagNameNS(S, "f")[0]?.textContent,
                    [...cell.getElementsByTagNameNS(S, "t")].map((t) => t.textContent).join(""),
                ]);
            return pairs
                .filter(
                    (pair) =>
                        JSON.stringify(cells(pair.before)) !== JSON.stringify(cells(pair.after)),
                )
                .map((pair) => pair.name);
        }, xmlPairs);
        expect(differences).toEqual([]);
        for (const pair of xmlPairs.filter(
            (pair) => pair.name.endsWith(".rels") || /chart[^/]*\.xml$/.test(pair.name),
        ))
            expect(pair.after).toBe(pair.before);
    });
}
