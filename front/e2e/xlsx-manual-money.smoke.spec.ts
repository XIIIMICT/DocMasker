import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

test("manual Excel amounts: numeric cell and exact text stay pending, export and restore", async ({
    page,
    context,
}, info) => {
    test.setTimeout(180000);
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires test entry");
    const login = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(login.headers().location).not.toContain("error=");
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /Excel/ }).click();
    const zip = await JSZip.loadAsync(
        await readFile(new URL("./fixtures/xlsx-money-simple-cycle.xlsx", import.meta.url)),
    );
    const xml = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    zip.file(
        "xl/worksheets/sheet1.xml",
        xml
            .replace(
                /(<row r="2"[^>]*>)(.*?)(<\/row>)/,
                '$1$2<c r="G2" t="n"><v>1234.56</v></c><c r="H2" t="inlineStr"><is><t>📎 значение 1350,25; остаток 50</t></is></c>$3',
            )
            .replace(/<dimension[^>]+\/>/, '<dimension ref="A1:H8"/>'),
    );
    await page.setInputFiles('input[type="file"][accept*=".xlsx"]', {
        name: "synthetic-manual.xlsx",
        mimeType: "application/octet-stream",
        buffer: await zip.generateAsync({ type: "nodebuffer" }),
    });
    await page.getByRole("button", { name: "Снять всё", exact: true }).click();
    await page.getByText("Суммы", { exact: true }).click();
    await page.getByRole("button", { name: "Начать проверку предложений" }).click();
    const first = page.getByLabel("Сумма Примеры!B2", { exact: true });
    await first.getByRole("button").first().click();
    await expect(page.locator(".xlsx-review__silurus-viewer")).toHaveAttribute(
        "aria-busy",
        "false",
    );
    const activeCell = page.locator('[data-review-cell="B2"][data-review-active="true"]');
    await expect(activeCell).toBeVisible();
    const rect = (await activeCell.boundingBox())!;
    await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
    const viewport = page.getByRole("region", { name: /^Spreadsheet viewport/ });
    for (let i = 0; i < 5; i++) await viewport.press("ArrowRight");
    await page.getByRole("button", { name: /— назначить тип/ }).click();
    await page.getByRole("menuitem", { name: "Суммы", exact: true }).click();
    const numeric = page.getByLabel("Сумма Примеры!G2", { exact: true });
    await expect(numeric).toContainText("На проверке");
    await expect(page.getByLabel("Что будет замаскировано", { exact: true })).toContainText(
        "вся числовая ячейка",
    );
    await numeric.getByRole("button", { name: "Подтвердить", exact: true }).click();
    await numeric.getByRole("button").first().click();
    await viewport.press("ArrowRight");
    const text = page.getByLabel("Текст выбранной ячейки", { exact: true });
    await expect(text).toContainText("1350,25");
    await text.evaluate((el) => {
        const node = el.firstChild!;
        const value = node.textContent!;
        const start = value.indexOf("1350,25");
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + 7);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        const rect = range.getBoundingClientRect();
        el.dispatchEvent(
            new MouseEvent("mouseup", {
                bubbles: true,
                button: 0,
                clientX: rect.x,
                clientY: rect.y,
            }),
        );
    });
    await page.getByRole("menuitem", { name: "Суммы", exact: true }).click();
    const fragment = page.getByLabel("Сумма Примеры!H2", { exact: true });
    await expect(fragment).toContainText("На проверке");
    await expect(
        page.getByLabel("Что будет замаскировано", { exact: true }).locator("mark"),
    ).toHaveText("1350,25");
    await page.screenshot({ path: info.outputPath("manual-money-pending.png"), fullPage: true });
    await fragment.getByRole("button", { name: "Подтвердить", exact: true }).click();
    for (const card of await page.locator("[data-money-id]").all()) {
        if (!(await card.getAttribute("data-money-id"))!.startsWith("money:manual:"))
            await card.getByRole("button", { name: "Отклонить", exact: true }).click();
    }
    await page
        .getByLabel("План экспорта сумм", { exact: true })
        .getByRole("button", { name: "Посмотреть изменения и предупреждения" })
        .click();
    const plan = page.getByRole("dialog", { name: "Изменения расчётов и диаграмм" });
    await plan.getByText("Проверил план изменений и возможные повторы", { exact: true }).click();
    await plan.getByRole("button", { name: "Подтвердить план и сформировать результат" }).click();
    const result = page.getByRole("button", { name: /^Только XLSX/ });
    await expect(result).toBeEnabled();
    const download = page.waitForEvent("download");
    await result.click();
    const saved = await download;
    await saved.saveAs(info.outputPath("masked.xlsx"));
    const keysDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: /^Только ключи/ }).click();
    const keys = await keysDownload;
    await keys.saveAs(info.outputPath("keys.yaml"));
    const final = await JSZip.loadAsync(await readFile((await saved.path())!));
    const finalXml = await final.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(finalXml).not.toContain("1234.56");
    expect(finalXml).not.toContain("1350,25");
    expect(finalXml).toContain("остаток 50");
    expect(await readFile((await keys.path())!, "utf8")).toContain("1350,25");
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка" }).click();
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.setInputFiles('input[type="file"][accept*=".xlsx"]', {
        name: "masked.xlsx",
        mimeType: "application/octet-stream",
        buffer: await readFile((await saved.path())!),
    });
    await page.setInputFiles('input[type="file"][accept*=".yaml"]', {
        name: "keys.yaml",
        mimeType: "application/x-yaml",
        buffer: await readFile((await keys.path())!),
    });
    await page.getByRole("button", { name: "Восстановить данные" }).click();
    await expect(page.getByText("Книга Excel восстановлена.")).toBeVisible();
    const restoredDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать файл", exact: true }).click();
    const restored = await restoredDownload;
    await restored.saveAs(info.outputPath("restored.xlsx"));
    const restoredZip = await JSZip.loadAsync(await readFile((await restored.path())!));
    const restoredXml = await restoredZip.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(restoredXml).toContain('r="G2" t="n"><v>1234.56</v>');
    expect(restoredXml).toContain("1350,25");
    await page.screenshot({ path: info.outputPath("manual-money.png"), fullPage: true });
});
