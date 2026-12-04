import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

async function sampleWorkbook(axisExamples = false): Promise<Buffer> {
    const zip = new JSZip();
    zip.file(
        "[Content_Types].xml",
        `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    );
    zip.file(
        "_rels/.rels",
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    );
    zip.file(
        "xl/workbook.xml",
        `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Контакты" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    );
    zip.file(
        "xl/_rels/workbook.xml.rels",
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    );
    zip.file(
        "xl/worksheets/sheet1.xml",
        `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
            <row r="1">
                <c r="A1" t="inlineStr"><is><t>ФИО</t></is></c>
                <c r="B1" t="inlineStr"><is><t>Номер телефона</t></is></c>
                <c r="C1" t="inlineStr"><is><t>ИНН сотрудника</t></is></c>
                <c r="D1" t="inlineStr"><is><t>СНИЛС</t></is></c>
                <c r="E1" t="inlineStr"><is><t>Номер заказа</t></is></c>
                ${axisExamples ? '<c r="G1" t="inlineStr"><is><t>Адрес доставки</t></is></c>' : ""}
            </row>
            <row r="2">
                <c r="A2" t="inlineStr"><is><t>Ким Ян Сан;</t></is></c>
                <c r="B2" t="n"><v>79001234567</v></c>
                <c r="C2" t="n"><v>9001234567</v></c>
                <c r="D2" t="n"><v>12345678901</v></c>
                <c r="E2" t="n"><v>79001234567</v></c>
                ${axisExamples ? '<c r="G2" t="inlineStr"><is><t>Sample route alpha</t></is></c>' : ""}
            </row>
            ${axisExamples ? '<row r="35"><c r="G35" t="inlineStr"><is><t>Sample route beta</t></is></c><c r="J35" t="inlineStr"><is><t>Sample value gamma</t></is></c></row>' : ""}
        </sheetData></worksheet>`,
    );
    return zip.generateAsync({ type: "nodebuffer" });
}

function decodeWorksheetText(xml: string): string {
    return xml.replace(/&#(\d+);/g, (_reference, code) => String.fromCodePoint(Number(code)));
}

async function workbookForPrint() {
    const zip = await JSZip.loadAsync(await sampleWorkbook());
    async function insert(path: string, before: string, xml: string) {
        const content = await zip.file(path)!.async("text");
        zip.file(path, content.replace(before, xml + before));
    }

    await insert(
        "xl/worksheets/sheet1.xml",
        "</sheetData>",
        '<row r="35"><c r="J35" t="inlineStr"><is><t>Appendix beyond the preview</t></is></c></row>' +
            '<row r="36" hidden="1"><c r="J36" t="inlineStr"><is><t>Hidden row value</t></is></c></row>',
    );
    for (const [id, name, value, state] of [
        [2, "Отчёт", "Summary &amp; totals", "visible"],
        [3, "Скрытый лист", "Hidden sheet value", "hidden"],
    ] as const) {
        await insert(
            "xl/workbook.xml",
            "</sheets>",
            `<sheet name="${name}" sheetId="${id}" r:id="rId${id}" state="${state}"/>`,
        );
        await insert(
            "xl/_rels/workbook.xml.rels",
            "</Relationships>",
            `<Relationship Id="rId${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${id}.xml"/>`,
        );
        await insert(
            "[Content_Types].xml",
            "</Types>",
            `<Override PartName="/xl/worksheets/sheet${id}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        );
        zip.file(
            `xl/worksheets/sheet${id}.xml`,
            `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${value}</t></is></c></row></sheetData></worksheet>`,
        );
    }
    return zip.generateAsync({ type: "nodebuffer" });
}

test("Excel keeps three steps, edits a full name, and restores numeric cells", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles({
        name: "sample.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await sampleWorkbook(),
    });
    await expect(page.getByRole("heading", { name: "sample.xlsx" })).toBeVisible();
    const step = (number: number) => page.getByRole("tab", { name: `Шаг ${number}`, exact: true });
    async function expectAlignedCards(number: number, stacked = false) {
        const cards = page
            .getByRole("tabpanel", { name: `Шаг ${number}`, exact: true })
            .locator(":scope > .card, :scope > .xlsx-review__layout > .card");
        const [header, first, last] = await Promise.all([
            page.locator(".xlsx-review > .tabs > .card").boundingBox(),
            cards.first().boundingBox(),
            cards.last().boundingBox(),
        ]);
        expect(first!.x).toBeCloseTo(header!.x, 0);
        expect(last!.x + last!.width).toBeCloseTo(header!.x + header!.width, 0);
        if (stacked) {
            expect(last!.x).toBeCloseTo(first!.x, 0);
            expect(last!.width).toBeCloseTo(first!.width, 0);
            expect(last!.y).toBeGreaterThanOrEqual(first!.y + first!.height);
        } else {
            expect(first!.y).toBeCloseTo(last!.y, 0);
        }
    }
    await expect(step(1)).toHaveAttribute("aria-selected", "true");
    await expect(step(2)).toBeDisabled();
    await expect(step(3)).toBeDisabled();
    await expectAlignedCards(1);
    await page.getByRole("button", { name: "Начать проверку предложений" }).click();
    await expect(step(2)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".xlsx-review__proposal")).toHaveCount(4);
    await expectAlignedCards(2);
    const acceptRemaining = page.getByRole("button", { name: "Принять все оставшиеся" });
    await expect(acceptRemaining).toBeVisible();
    await expect(acceptRemaining).toBeEnabled();
    const nameMatch = page.locator("#xlsx-cell-0-A2 .xlsx-review__match");
    await expect(nameMatch).toHaveText("Ким Ян Сан;");
    await expect(page.locator("#xlsx-cell-0-B2 .xlsx-review__match")).toHaveText("79001234567");
    await expect(page.locator("#xlsx-cell-0-C2 .xlsx-review__match")).toHaveText("9001234567");
    await expect(page.locator("#xlsx-cell-0-D2 .xlsx-review__match")).toHaveText("12345678901");
    await expect(page.locator("#xlsx-cell-0-E2 .xlsx-review__match")).toHaveCount(0);
    await expect(page.locator(".xlsx-review__type").filter({ hasText: /^ИНН$/ })).toBeVisible();
    await page.screenshot({ path: "test-results/xlsx-review-desktop.png", fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("tab", { name: "Системная", exact: true })).toBeVisible();
    await expectAlignedCards(2, true);
    await page.screenshot({ path: "test-results/xlsx-review-mobile.png", fullPage: true });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole("tab", { name: "Тёмная", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await page.screenshot({ path: "test-results/xlsx-review-dark.png", fullPage: true });
    await page.getByRole("tab", { name: "Светлая", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/\blight\b/);

    await page.getByRole("button", { name: "Изменить фрагмент" }).click();
    const editor = page.getByRole("dialog", { name: "Изменить фрагмент" });
    await editor.getByRole("button", { name: "− слово справа" }).click();
    await expect(editor.locator("mark")).toHaveText("Ким Ян");
    await editor.getByRole("button", { name: "+ слово справа" }).click();
    await expect(editor.locator("mark")).toHaveText("Ким Ян Сан");
    await editor.getByRole("tab", { name: "По символу" }).click();
    await editor.getByRole("button", { name: "+ символ справа" }).click();
    await expect(editor.locator("mark")).toHaveText("Ким Ян Сан;");
    await editor.getByRole("button", { name: "− символ справа" }).click();
    await editor.getByRole("button", { name: "Сохранить границы" }).click();
    await expect(nameMatch).toHaveText("Ким Ян Сан");
    await step(1).click();
    await step(2).click();
    await page.getByRole("tab", { name: "Оригинал с пометками" }).click();
    await expect(nameMatch).toHaveText("Ким Ян Сан");

    await page.getByRole("button", { name: "Принять", exact: true }).click();
    const stack = page.getByRole("button", { name: /Принятые предложения/ });
    const nameCard = page.locator(".xlsx-review__proposal").filter({ hasText: "Ким Ян Сан" });
    await expect(stack).toContainText("✓ 1");
    await expect(stack).toHaveAttribute("aria-expanded", "false");
    await expect(nameCard).toHaveCount(0);
    await expect(page.locator(".xlsx-review__proposal.is-selected")).toContainText("79001234567");
    await nameMatch.click();
    await expect(stack).toHaveAttribute("aria-expanded", "true");
    await expect(nameCard).toHaveClass(/is-selected/);
    await stack.click();
    await expect(nameCard).toHaveCount(0);
    await expect(page.locator(".xlsx-review__proposal.is-selected")).toContainText("79001234567");
    await page.getByRole("button", { name: "Отклонить" }).click();
    await acceptRemaining.click();
    await expect(step(3)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("button", { name: /Только XLSX/ })).toBeEnabled();
    await expect(page.getByRole("button", { name: /Только ключи/ })).toBeEnabled();
    await expectAlignedCards(3);
    await page.setViewportSize({ width: 390, height: 844 });
    await expectAlignedCards(3, true);
    await page.setViewportSize({ width: 1280, height: 720 });

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: /XLSX \+ ключи в ZIP/ }).click();
    const archive = await JSZip.loadAsync(await readFile(await (await downloadPromise).path()));
    const workbookFile = Object.values(archive.files).find((entry) => entry.name.endsWith(".xlsx"));
    const keysFile = Object.values(archive.files).find((entry) => entry.name.endsWith(".yaml"));
    expect(workbookFile).toBeDefined();
    expect(keysFile).toBeDefined();
    const resultWorkbook = await JSZip.loadAsync(await workbookFile!.async("nodebuffer"));
    const sheetXml = decodeWorksheetText(
        await resultWorkbook.file("xl/worksheets/sheet1.xml")!.async("text"),
    );
    expect(sheetXml).toContain("[PERSON_1];");
    expect(sheetXml).toContain("[BANK_DETAILS_1]");
    expect(sheetXml).toContain("[SNILS_1]");
    expect(sheetXml).toContain('<c r="B2" t="n"><v>79001234567</v></c>');
    expect(sheetXml).toContain('<c r="E2" t="n"><v>79001234567</v></c>');
    expect(sheetXml).not.toContain("<v>9001234567</v>");
    expect(sheetXml).not.toContain("12345678901");
    expect(sheetXml).not.toContain("Ким Ян Сан");
    const keys = await keysFile!.async("text");
    expect(keys).toContain("Ким Ян Сан");
    expect(keys).not.toContain("79001234567");
    const manifest = JSON.parse(await archive.file("manifest.json")!.async("text"));
    expect(manifest.statistics.total_occurrences).toBe(3);

    await step(2).click();
    await expect(stack).toContainText("✓ 3");
    await expect(stack).toHaveAttribute("aria-expanded", "false");
    await expect(acceptRemaining).toBeDisabled();
    await page.getByRole("tab", { name: "Оригинал с пометками" }).click();
    await expect(nameMatch).toHaveText("Ким Ян Сан");
    await step(3).click();
    await expect(page.getByRole("button", { name: /Только XLSX/ })).toBeEnabled();
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка" }).click();
    await expect(page.getByRole("tab", { name: /Excel/ })).toBeVisible();
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles({
        name: "sample (замаскированный).xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await workbookFile!.async("nodebuffer"),
    });
    await page.locator('input[type="file"][accept*=".yaml"]').setInputFiles({
        name: "sample (ключи демаскировки).yaml",
        mimeType: "application/x-yaml",
        buffer: await keysFile!.async("nodebuffer"),
    });
    await page.getByRole("button", { name: "Восстановить данные" }).click();
    await expect(page.getByText("Книга Excel восстановлена.")).toBeVisible();
    const restoredDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать файл" }).click();
    const restoredWorkbook = await JSZip.loadAsync(
        await readFile(await (await restoredDownload).path()),
    );
    const restoredXml = decodeWorksheetText(
        await restoredWorkbook.file("xl/worksheets/sheet1.xml")!.async("text"),
    );
    expect(restoredXml).toContain("Ким Ян Сан;");
    expect(restoredXml).toContain('<c r="C2" t="n"><v>9001234567</v></c>');
    expect(restoredXml).toContain('<c r="D2" t="n"><v>12345678901</v></c>');
    await page.getByRole("button", { name: /Режим: Демаскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Маскировка", exact: true }).click();
    await expect(step(3)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("button", { name: /Только XLSX/ })).toBeEnabled();

    await page.getByRole("button", { name: "Выбрать другой файл" }).click();
    await expect(page.getByRole("tab", { name: "Word .docx", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.getByRole("button", { name: "Выбрать файл", exact: true })).toBeEnabled();
    await expect(page.getByRole("tab", { name: "Ключи демаскировки" })).toBeDisabled();
    await page.getByRole("tab", { name: "Excel .xlsx", exact: true }).click();
    const workbookInput = page.locator('input[type="file"][accept*=".xlsx"]');
    await expect(workbookInput).toHaveValue("");
    await workbookInput.setInputFiles({
        name: "sample.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await sampleWorkbook(),
    });
    await expect(step(1)).toHaveAttribute("aria-selected", "true");
    await expect(step(3)).toBeDisabled();
});

test("Excel assigns complete rows and columns and shows the same masks in the preview and download", async ({
    page,
}) => {
    await page.goto("/");
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles({
        name: "axis-sample.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await sampleWorkbook(true),
    });
    await page.getByRole("button", { name: "Начать проверку предложений" }).click();
    const resultTab = page.getByRole("tab", { name: "Итоговый XLSX" });
    const originalTab = page.getByRole("tab", { name: "Оригинал с пометками" });
    const keysTab = page.getByRole("tab", { name: "Ключи демаскировки" });
    const phone = page.locator("#xlsx-cell-0-B2");
    await resultTab.click();
    await expect(phone).toHaveText("[PHONE_1]");
    await phone.getByRole("button").click();
    await page.getByRole("button", { name: "Отклонить" }).click();
    await expect(resultTab).toHaveAttribute("aria-selected", "true");
    await expect(phone).toHaveText("79001234567");

    await originalTab.click();
    await expect(page.locator("#xlsx-cell-0-G35")).toHaveCount(0);
    await page.getByRole("button", { name: /Столбец G — назначить тип/ }).click();
    await page.getByRole("menuitem", { name: "Адреса", exact: true }).click();
    await expect(page.getByText("Столбец G · ячеек с назначенным типом: 2.")).toBeVisible();
    await expect(page.locator("#xlsx-cell-0-G35 .xlsx-review__match")).toHaveText(
        "Sample route beta",
    );
    await page.getByRole("button", { name: /Строка 35 — назначить тип/ }).click();
    await page.getByRole("menuitem", { name: "ФИО", exact: true }).click();
    await expect(page.getByText("Строка 35 · ячеек с назначенным типом: 2.")).toBeVisible();
    await expect(page.locator("#xlsx-cell-0-J35 .xlsx-review__match")).toHaveText(
        "Sample value gamma",
    );

    await page.getByRole("button", { name: /Строка 35 — назначить тип/ }).click();
    await page.getByRole("menuitem", { name: "Снять назначение", exact: true }).click();
    await expect(page.getByText("Строка 35 · назначение снято.")).toBeVisible();
    await page.getByRole("button", { name: "Указать строку или столбец" }).click();
    await page.getByRole("textbox", { name: "Строка или столбец" }).fill("35");
    await page.getByText("Назначить тип", { exact: true }).click();
    await page.getByRole("menuitem", { name: "ФИО", exact: true }).click();

    await keysTab.click();
    const keys = page.locator('pre[aria-label="Ключи демаскировки YAML"]');
    await expect(keys).toContainText("Sample value gamma");
    await expect(keys).not.toContainText("79001234567");
    await resultTab.click();
    await expect(page.locator("#xlsx-cell-0-G1")).toHaveText("Адрес доставки");
    await expect(page.locator("#xlsx-cell-0-G2")).toHaveText("[ADDRESS_1]");
    await expect(page.locator("#xlsx-cell-0-G35")).toHaveText("[PERSON_2]");
    await expect(page.locator("#xlsx-cell-0-J35")).toHaveText("[PERSON_3]");

    for (const coordinate of ["A2", "C2", "D2"]) {
        await page.locator(`#xlsx-cell-0-${coordinate}`).getByRole("button").click();
        await page.getByRole("button", { name: "Принять", exact: true }).click();
    }
    await page.getByRole("button", { name: "Сформировать результат" }).click();
    await expect(resultTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#xlsx-cell-0-J35")).toHaveText("[PERSON_3]");
    await keysTab.click();
    const previewKeys = await keys.innerText();
    const saved = page.waitForEvent("download");
    await page.getByRole("button", { name: /XLSX \+ ключи в ZIP/ }).click();
    const archive = await JSZip.loadAsync(await readFile(await (await saved).path()));
    const keysFile = Object.values(archive.files).find((item) => item.name.endsWith(".yaml"));
    expect((await keysFile!.async("text")).trim()).toBe(previewKeys.trim());
    const document = Object.values(archive.files).find((item) => item.name.endsWith(".xlsx"));
    const exported = await JSZip.loadAsync(await document!.async("nodebuffer"));
    const xml = decodeWorksheetText(await exported.file("xl/worksheets/sheet1.xml")!.async("text"));
    expect(xml).toContain('<c r="J35" t="inlineStr"><is><t>[PERSON_3]</t></is></c>');
    expect(xml).toContain('<c r="B2" t="n"><v>79001234567</v></c>');
});

test("Excel prints the visible sheets from the final workbook and prepares an email draft", async ({
    page,
}) => {
    await page.addInitScript(() => {
        if (window === window.top) {
            window.open = (url) => {
                document.documentElement.dataset.mailDraft = String(url);
                return null;
            };
        } else {
            window.print = () => {
                document.documentElement.dataset.printRequested = "true";
            };
        }
    });
    await page.goto("/");
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles({
        name: "sample.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await workbookForPrint(),
    });
    await page.getByRole("button", { name: "Начать проверку предложений" }).click();
    const print = page.getByRole("button", { name: "Печать", exact: true });
    await expect(print).toHaveCount(0);
    await page.getByRole("button", { name: "Принять все оставшиеся" }).click();
    await expect(print).toBeEnabled();
    await expect(print).toHaveClass(/button--tertiary/);
    await expect(page.locator("#xlsx-cell-0-J35")).toHaveCount(0);

    await page.getByRole("tab", { name: "Ключи демаскировки" }).click();
    await expect(print).toBeDisabled();
    await page.getByRole("tab", { name: "Итоговый XLSX" }).click();
    await print.click();
    const printSelector = 'iframe[title="Печать Excel"]';
    const frame = page.frameLocator(printSelector);
    await expect(frame.locator("html")).toHaveAttribute("data-print-requested", "true");
    await expect(frame.getByRole("heading", { name: "Отчёт", includeHidden: true })).toBeAttached();
    const printBody = frame.locator("body");
    await expect(printBody).toContainText("[PERSON_1]");
    await expect(printBody).toContainText("Summary & totals");
    await expect(printBody).toContainText("Appendix beyond the preview");
    await expect(printBody).not.toContainText(/Ким Ян Сан|Hidden (sheet|row) value/);
    await page.locator(printSelector).evaluate((element: HTMLIFrameElement) => {
        element.contentWindow?.dispatchEvent(new Event("afterprint"));
    });
    await expect(page.locator(printSelector)).toHaveCount(0);

    const attached = page.waitForEvent("download");
    await page.getByRole("button", { name: "Подготовить письмо" }).click();
    const file = await attached;
    expect(file.suggestedFilename()).toBe("sample (замаскированный).xlsx");
    const draft = new URL((await page.locator("html").getAttribute("data-mail-draft"))!);
    expect(draft.protocol).toBe("mailto:");
    expect(draft.searchParams.get("subject")).toBe("Итоговый XLSX — sample.xlsx");
    expect(draft.searchParams.get("body")).toContain(file.suggestedFilename());
    const workbook = await JSZip.loadAsync(await readFile(await file.path()));
    const worksheet = await workbook.file("xl/worksheets/sheet1.xml")!.async("text");
    expect(worksheet).toContain("[PERSON_1]");
    expect(decodeWorksheetText(worksheet)).not.toContain("Ким Ян Сан");
});
