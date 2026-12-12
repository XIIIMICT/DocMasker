import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";
import { SignJWT } from "jose";
import JSZip from "jszip";

async function expectPainted(page: Page, text: string) {
    await expect(page.locator(".xlsx-review__silurus-viewer")).toHaveAttribute(
        "aria-busy",
        "false",
    );
    await expect
        .poll(() =>
            page
                .locator(".xlsx-review__silurus-viewer canvas")
                .evaluateAll((canvases) =>
                    canvases.flatMap((canvas) => [
                        ...((canvas as HTMLCanvasElement & { paintedText?: Set<string> })
                            .paintedText ?? []),
                    ]),
                ),
        )
        .toContain(text);
}

function proposal(page: Page, coordinate: string) {
    return page
        .locator(".xlsx-review__proposal")
        .filter({ hasText: new RegExp(`Контакты · ${coordinate}$|Контакты · ${coordinate}\\D`) });
}

async function assignAxis(page: Page, index: string, label: string) {
    const picker = page.getByRole("button", { name: "Указать строку или столбец" });
    if ((await picker.getAttribute("aria-expanded")) !== "true") await picker.click();
    await page.getByRole("textbox", { name: "Строка или столбец" }).fill(index);
    await page.getByRole("button", { name: /— назначить тип/ }).click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
}

async function selectFragment(page: Page, selector: string, text: string) {
    await page.locator(selector).evaluate((element, text) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode as Text;
            const start = node.data.indexOf(text);
            if (start < 0) continue;
            const range = document.createRange();
            range.setStart(node, start);
            range.setEnd(node, start + text.length);
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
            const rect = range.getBoundingClientRect();
            element.dispatchEvent(
                new MouseEvent("mouseup", {
                    bubbles: true,
                    button: 0,
                    clientX: rect.x + rect.width / 2,
                    clientY: rect.y + rect.height / 2,
                }),
            );
            return;
        }
        throw new Error("Synthetic selection text missing");
    }, text);
}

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
        "xl/styles.xml",
        '<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    );
    zip.file(
        "[Content_Types].xml",
        (await zip.file("[Content_Types].xml")!.async("text")).replace(
            "</Types>",
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
        ),
    );
    zip.file(
        "xl/_rels/workbook.xml.rels",
        (await zip.file("xl/_rels/workbook.xml.rels")!.async("text")).replace(
            "</Relationships>",
            '<Relationship Id="rStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
        ),
    );
    zip.file(
        "xl/worksheets/sheet1.xml",
        `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="10" width="27" customWidth="1"/></cols><sheetData>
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

test.beforeEach(async ({ context, page }) => {
    await page.addLocatorHandler(
        page.getByRole("button", { name: "Закрыть инструкцию" }),
        async () => {
            await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        },
    );
    await context.addInitScript(() => {
        const paint = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
            const canvas = this.canvas as HTMLCanvasElement & {
                paintedText?: Set<string>;
                paintedPositions?: Map<string, { x: number; y: number }>;
            };
            canvas.paintedText ??= new Set();
            canvas.paintedText.add(text);
            canvas.paintedPositions ??= new Map();
            const point = this.getTransform().transformPoint(new DOMPoint(x, y));
            canvas.paintedPositions.set(text, { x: point.x, y: point.y });
            if (maxWidth === undefined) paint.call(this, text, x, y);
            else paint.call(this, text, x, y, maxWidth);
        };
    });
    const origin = process.env.AUTH_APP_ORIGIN;
    const secret = process.env.AUTH_SESSION_SECRET;
    if (process.env.AUTH_ACCESS_MODE === "temporary" && origin) {
        const response = await context.request.post("/api/auth/temporary", {
            headers: { Origin: origin },
            maxRedirects: 0,
        });
        expect(response.status()).toBe(303);
        return;
    }
    if (!origin || !secret)
        throw new Error("Local authentication settings are required for this test");
    const token = await new SignJWT({ provider: "telegram" })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setIssuer(new URL(origin).origin)
        .setAudience("docmasker")
        .setSubject("9999999999")
        .setIssuedAt()
        .setExpirationTime("15m")
        .sign(new TextEncoder().encode(secret));
    await context.addCookies([
        {
            name: "docmasker_session",
            value: token,
            url: process.env.E2E_BASE_URL ?? "http://127.0.0.1:5001",
            httpOnly: true,
            sameSite: "Lax",
        },
    ]);
});

test("Excel acceptance keeps the loaded preview and rejection updates its actual values", async ({
    page,
}) => {
    const previewRequests: string[] = [];
    page.on("request", (request) => {
        if (/\/api\/(preview-xlsx-review|apply-xlsx-review)$/.test(new URL(request.url()).pathname))
            previewRequests.push(request.url());
    });
    await page.goto("/");
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles({
        name: "sample.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await sampleWorkbook(),
    });
    await page.getByRole("button", { name: "Начать анализ" }).click();
    await expectPainted(page, "Ким Ян Сан;");
    await expect(proposal(page, "A2")).toBeVisible();
    await expect(page.locator('[data-review-cell="A2"]')).toBeVisible();
    await expect(page.locator('[data-review-cell="A2"]')).toHaveCSS("border-top-width", "2px");
    const original = await page
        .locator(".xlsx-review__silurus-viewer canvas")
        .first()
        .elementHandle();
    await proposal(page, "A2").getByRole("button", { name: "Принять", exact: true }).click();
    await expect(page.locator('[data-review-cell="A2"]')).toHaveAttribute(
        "data-review-decision",
        "accepted",
    );
    expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
    await page.getByRole("tab", { name: "Итоговый XLSX", exact: true }).click();
    await expectPainted(page, "[PERSON_1]");
    expect(previewRequests).toHaveLength(1);
    await proposal(page, "B2").getByRole("button", { name: "Принять", exact: true }).click();
    await expect(page.locator('[data-review-cell="B2"]')).toHaveAttribute(
        "data-review-decision",
        "accepted",
    );
    // Allow the old 160 ms request debounce to elapse before asserting no reload.
    await page.waitForTimeout(350);
    expect(previewRequests).toHaveLength(1);
    await expectPainted(page, "[PERSON_1]");
    await proposal(page, "C2").getByRole("button", { name: "Отклонить", exact: true }).click();
    await expectPainted(page, "9001234567");
    expect(previewRequests).toHaveLength(2);
});

test("Excel accepts identical names on every sheet as one decision and collapses them into the stack", async ({
    page,
}) => {
    const zip = await JSZip.loadAsync(await workbookForPrint());
    zip.file(
        "xl/worksheets/sheet1.xml",
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
            '<row r="1"><c r="A1" t="inlineStr"><is><t>ФИО</t></is></c></row>' +
            '<row r="2"><c r="A2" t="inlineStr"><is><t>Ким Ян Сан;</t></is></c></row>' +
            '<row r="3"><c r="A3" t="inlineStr"><is><t>Ким Ян Сан;</t></is></c></row></sheetData></worksheet>',
    );
    const fillerRows = Array.from(
        { length: 57 },
        (_value, index) =>
            `<row r="${index + 3}"><c r="C${index + 3}" t="inlineStr"><is><t>Служебная строка</t></is></c></row>`,
    ).join("");
    for (const index of [2, 3]) {
        const sheetData =
            index === 2
                ? '<row r="1"><c r="A1" t="inlineStr"><is><t>ФИО</t></is></c><c r="B1" t="inlineStr"><is><t>Номер телефона</t></is></c></row>' +
                  '<row r="2"><c r="A2" t="inlineStr"><is><t>Ким Ян Сан;</t></is></c></row>' +
                  fillerRows +
                  '<row r="60"><c r="B60" t="n"><v>79015551234</v></c></row>'
                : '<row r="1"><c r="A1" t="inlineStr"><is><t>ФИО</t></is></c></row>' +
                  '<row r="2"><c r="A2" t="inlineStr"><is><t>Ким Ян Сан;</t></is></c></row>';
        zip.file(
            `xl/worksheets/sheet${index}.xml`,
            `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetData}</sheetData></worksheet>`,
        );
    }
    await page.goto("/");
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles({
        name: "repeated.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await zip.generateAsync({ type: "nodebuffer" }),
    });
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    const name = proposal(page, "A2");
    await expect(name).toContainText("Совпадений в книге: 4", { timeout: 20000 });
    await name.getByRole("button", { name: "Принять", exact: true }).click();
    await expect(
        page.locator(".xlsx-review__proposal").filter({ hasText: "Ким Ян Сан;" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Принятые предложения/ })).toContainText("4");
    const nextPending = page.locator(".xlsx-review__proposal.is-selected");
    await expect(nextPending).toContainText("79015551234");
    await expect(nextPending).toContainText("B60");
    await expect(page.locator(".xlsx-review__silurus-viewer")).toHaveAttribute(
        "aria-busy",
        "false",
    );
    await expect
        .poll(() =>
            page.locator(".xlsx-review__silurus-viewer canvas").evaluateAll((canvases) => {
                let distance = Number.POSITIVE_INFINITY;
                for (const element of canvases) {
                    const canvas = element as HTMLCanvasElement & {
                        paintedPositions?: Map<string, { x: number; y: number }>;
                    };
                    const row = canvas.paintedPositions?.get("60");
                    if (row) distance = Math.min(distance, Math.abs(row.y - canvas.height / 2));
                }
                return distance;
            }),
        )
        .toBeLessThan(40);
    await page.getByRole("button", { name: "Принять все оставшиеся" }).click();
    const document = page.getByRole("button", { name: /^Только XLSX/ });
    await expect(document).toBeEnabled();
    const [download] = await Promise.all([page.waitForEvent("download"), document.click()]);
    const output = await JSZip.loadAsync(await readFile((await download.path())!));
    const first = decodeWorksheetText(await output.file("xl/worksheets/sheet1.xml")!.async("text"));
    expect(first.match(/\[PERSON_1\]/g)).toHaveLength(2);
    for (const index of [2, 3])
        expect(
            decodeWorksheetText(
                await output.file(`xl/worksheets/sheet${index}.xml`)!.async("text"),
            ),
        ).toContain("[PERSON_1]");
});

test("поиск в Excel находит без учёта регистра, центрирует ячейку и маскирует все совпадения выбранным типом", async ({
    page,
}) => {
    let initialReviewPending = true;
    await page.route("**/api/review-xlsx", async (route) => {
        const body = route.request().postData() ?? "";
        if (initialReviewPending && body.includes('name="async_review"')) {
            initialReviewPending = false;
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    proposals: [],
                    sheets: [{ name: "Контакты", row_count: 2, column_count: 5, cells: [] }],
                }),
            });
            return;
        }
        await route.continue();
    });
    await page.goto("/");
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles({
        name: "search.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await sampleWorkbook(),
    });
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await expect(page.getByRole("tab", { name: "Шаг 2", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );

    const searchToggle = page.getByRole("button", { name: "Поиск по документу" });
    await searchToggle.click();
    await page.getByRole("textbox", { name: "Искать текст по книге Excel" }).fill("ким ян сан");
    await page.getByRole("button", { name: /Тип найденных совпадений/ }).click();
    await page.getByRole("menuitemradio", { name: "Организации" }).click();
    await page.getByRole("button", { name: "Найти", exact: true }).click();
    await expect(page.locator('[data-search-cell="A2"]')).toBeVisible();
    await expect(page.getByRole("button", { name: /Контакты!A2/ })).toBeVisible();
    await expect(searchToggle).toHaveAttribute("aria-expanded", "false");
    await page.getByRole("button", { name: "Маскировать все совпадения (1)" }).click();
    await expect(page.getByText("Добавлено и принято совпадений: 1.")).toBeVisible();
    await expect(page.locator(".review-accepted-stack")).toContainText("1");
});

test("Excel keeps three steps, edits a full name, and restores numeric cells", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles({
        name: "sample.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await sampleWorkbook(),
    });
    await expect(page.locator("header strong", { hasText: "sample.xlsx" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Профиль маскирования" })).toBeVisible();
    const step = (number: number) => page.getByRole("tab", { name: `Шаг ${number}`, exact: true });
    async function expectAlignedCards(number: number, stacked = false) {
        const cards = page
            .getByRole("tabpanel", { name: `Шаг ${number}`, exact: true })
            .locator(":scope > .xlsx-review__layout > *");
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
    await page.getByRole("button", { name: "Начать анализ" }).click();
    await expectPainted(page, "Ким Ян Сан;");
    await expect(step(2)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".xlsx-review__proposal")).toHaveCount(4);
    await expectAlignedCards(2);
    const acceptRemaining = page.getByRole("button", { name: "Принять все оставшиеся" });
    await expect(acceptRemaining).toBeVisible();
    await expect(acceptRemaining).toBeEnabled();
    await expectPainted(page, "Ким Ян Сан;");
    await expect(proposal(page, "A2")).toContainText("Ким Ян Сан;");
    await expect(proposal(page, "B2")).toContainText("79001234567");
    await expect(proposal(page, "C2")).toContainText("9001234567");
    await expect(proposal(page, "D2")).toContainText("12345678901");
    await expect(proposal(page, "E2")).toHaveCount(0);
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
    await expect(proposal(page, "A2").locator("strong")).toHaveText("Ким Ян Сан");
    await step(1).click();
    await step(2).click();
    await page.getByRole("tab", { name: "Оригинал с пометками" }).click();
    await expectPainted(page, "Ким Ян Сан;");

    await page.getByRole("button", { name: "Принять", exact: true }).click();
    const stack = page.getByRole("button", { name: /Принятые предложения/ });
    const nameCard = page.locator(".xlsx-review__proposal").filter({ hasText: "Ким Ян Сан" });
    await expect(stack).toContainText("✓ 1");
    await expect(stack).toHaveAttribute("aria-expanded", "false");
    await expect(nameCard).toHaveCount(0);
    await expect(page.locator(".xlsx-review__proposal.is-selected")).toContainText("79001234567");
    await expect(page.locator(".xlsx-review__silurus-viewer")).toHaveAttribute(
        "aria-busy",
        "false",
    );
    await page.getByRole("region", { name: /^Spreadsheet viewport/ }).press("ArrowLeft");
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
    await expectPainted(page, "Ким Ян Сан;");
    await step(3).click();
    await expect(page.getByRole("button", { name: /Только XLSX/ })).toBeEnabled();
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка" }).click();
    await expect(page.getByRole("tab", { name: /Excel/ })).toBeVisible();
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles([
        {
            name: "sample (замаскированный).xlsx",
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            buffer: await workbookFile!.async("nodebuffer"),
        },
        {
            name: "sample (ключи демаскировки).yaml",
            mimeType: "application/x-yaml",
            buffer: await keysFile!.async("nodebuffer"),
        },
    ]);
    await page.getByRole("button", { name: "Восстановить данные" }).click();
    await expect(page.getByText(/Оригинал восстановлен\. Скачайте файл/)).toBeVisible();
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
    await expect(page.getByRole("tab", { name: /Word \/ Excel/ })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.getByRole("button", { name: "Выбрать файл", exact: true })).toBeEnabled();
    await expect(page.getByRole("tab", { name: "Ключи демаскировки" })).toBeDisabled();
    await page.getByRole("tab", { name: /Word \/ Excel/ }).click();
    const workbookInput = page.locator('input[type="file"][accept*=".xlsx"]');
    await expect(workbookInput).toHaveValue("");
    await workbookInput.setInputFiles({
        name: "sample.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await sampleWorkbook(),
    });
    await expect(page.getByRole("heading", { name: "Профиль маскирования" })).toBeVisible();
    await expect(step(3)).toHaveCount(0);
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
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    const resultTab = page.getByRole("tab", { name: "Итоговый XLSX" });
    const originalTab = page.getByRole("tab", { name: "Оригинал с пометками" });
    const keysTab = page.getByRole("tab", { name: "Ключи демаскировки" });
    await resultTab.click();
    await expectPainted(page, "[PHONE_1]");
    await proposal(page, "B2").getByRole("button", { expanded: false }).click();
    await page.getByRole("button", { name: "Отклонить" }).click();
    await expect(resultTab).toHaveAttribute("aria-selected", "true");
    await expectPainted(page, "79001234567");

    await originalTab.click();
    await assignAxis(page, "G", "Адреса");
    await expect(page.getByText("Столбец G · ячеек с назначенным типом: 2.")).toBeVisible();
    await expect(proposal(page, "G35")).toContainText("Sample route beta");
    await assignAxis(page, "35", "ФИО");
    await expect(page.getByText("Строка 35 · ячеек с назначенным типом: 2.")).toBeVisible();
    await expect(proposal(page, "J35")).toContainText("Sample value gamma");

    await assignAxis(page, "35", "Снять назначение");
    await expect(page.getByText("Строка 35 · назначение снято.")).toBeVisible();
    await assignAxis(page, "35", "ФИО");

    await keysTab.click();
    const keys = page.locator('pre[aria-label="Ключи демаскировки YAML"]');
    await expect(keys).toContainText("Sample value gamma");
    await expect(keys).not.toContainText("79001234567");
    await resultTab.click();
    await expectPainted(page, "[PERSON_2]");
    await proposal(page, "J35").getByRole("button", { expanded: false }).click();
    await expectPainted(page, "[PERSON_3]");

    for (const coordinate of ["A2", "C2", "D2"]) {
        await proposal(page, coordinate).getByRole("button").first().click();
        await page.getByRole("button", { name: "Принять", exact: true }).click();
    }
    // The final decision advances directly to step 3; prepare the downloadable bundle.
    await expect(resultTab).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "Повторить формирование" }).click();
    await expect(page.getByRole("button", { name: /XLSX \+ ключи в ZIP/ })).toBeEnabled();
    await expectPainted(page, "[PERSON_1]");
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
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    const print = page.getByRole("button", { name: "Печать", exact: true });
    await expect(print).toHaveCount(0);
    await page.getByRole("button", { name: "Принять все оставшиеся" }).click();
    await expect(print).toBeEnabled();
    await expect(print).toHaveClass(/button--tertiary/);
    await expectPainted(page, "[PERSON_1]");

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

test("Word selects an undetected fragment inside a table and offers the complete entity catalogue", async ({
    page,
}) => {
    await page.route("**/api/apply-review", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 700));
        await route.continue();
    });
    const zip = await JSZip.loadAsync(
        await readFile(fileURLToPath(new URL("./fixtures/sample.docx", import.meta.url))),
    );
    const xml = await zip.file("word/document.xml")!.async("text");
    zip.file(
        "word/document.xml",
        xml.replace(
            "</w:body>",
            "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Регистрационный код: AB-42</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>",
        ),
    );
    await page.goto("/");
    await page.locator('input[type="file"][accept*=".docx"]').setInputFiles({
        name: "manual-table.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: await zip.generateAsync({ type: "nodebuffer" }),
    });
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await expect(page.locator(".review-card").first()).toBeVisible();
    await page.getByRole("tab", { name: "Оригинал с пометками" }).click();
    await expect(page.locator(".docx-viewer__surface")).toContainText("AB-42");
    await selectFragment(page, ".docx-viewer__surface", "AB-42");
    const menu = page.getByRole("menu", { name: "Тип чувствительных данных", exact: true });
    await expect(menu.getByRole("menuitem", { name: "СНИЛС", exact: true })).toBeVisible();
    await menu.getByRole("menuitem", { name: "Паспорт РФ", exact: true }).click();
    const card = page.locator(".review-card").filter({ hasText: "AB-42" });
    await expect(card).toContainText("Паспорт РФ");
    await card.getByRole("button", { name: "Принять", exact: true }).click();
    await page.getByRole("tab", { name: "Итоговый DOCX", exact: true }).click();
    await expect(page.locator(".docx-viewer__surface")).toContainText("[PASSPORT_RU_1]");
});

test("Excel manually assigns both a word and a selected rectangular area", async ({ page }) => {
    const zip = await JSZip.loadAsync(await sampleWorkbook(true));
    const xml = await zip.file("xl/worksheets/sheet1.xml")!.async("text");
    zip.file(
        "xl/worksheets/sheet1.xml",
        xml.replace(
            '<c r="G2"',
            '<c r="H2" t="inlineStr"><is><t>MASK-A</t></is></c><c r="I2" t="inlineStr"><is><t>MASK-B</t></is></c><c r="G2"',
        ),
    );
    await page.goto("/");
    await page.getByRole("tab", { name: /Excel/ }).click();
    await page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles({
        name: "manual.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: await zip.generateAsync({ type: "nodebuffer" }),
    });
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await expectPainted(page, "Ким Ян Сан;");
    const viewport = page.getByRole("region", { name: /^Spreadsheet viewport/ });
    // Rendering text does not mean asynchronous initial navigation has ended.
    // Establish the keyboard starting cell through its exact viewer rectangle.
    const firstCell = page.locator('.xlsx-review__highlights [data-review-cell="A2"]');
    await expect(firstCell).toBeVisible();
    const firstRect = (await firstCell.boundingBox())!;
    await page.mouse.click(firstRect.x + firstRect.width / 2, firstRect.y + firstRect.height / 2);
    await viewport.press("ArrowRight");
    await expectPainted(page, "79001234567");
    // Move from B2 to G2, where the detector has no proposal.
    for (let i = 0; i < 5; i++) await viewport.press("ArrowRight");
    const cellText = page.locator('[aria-label="Текст выбранной ячейки"]');
    await expect(cellText).toHaveText("Sample route alpha");
    await selectFragment(page, '[aria-label="Текст выбранной ячейки"]', "alpha");
    await page
        .getByRole("menu", { name: "Тип чувствительных данных Excel" })
        .getByRole("menuitem", { name: "СНИЛС", exact: true })
        .click();
    await expect(proposal(page, "G2")).toContainText("СНИЛС");
    await expectPainted(page, "Sample route alpha");
    await viewport.press("ArrowRight");
    await expect(cellText).toHaveText("MASK-A");
    await expectPainted(page, "MASK-B");
    const points = await page.locator(".xlsx-review__silurus-viewer canvas").evaluate((element) => {
        const canvas = element as HTMLCanvasElement & {
            paintedPositions: Map<string, { x: number; y: number }>;
        };
        const rect = canvas.getBoundingClientRect();
        return ["MASK-A", "MASK-B"].map((text) => {
            const p = canvas.paintedPositions.get(text)!;
            return {
                x: rect.x + ((p.x + 3) * rect.width) / canvas.width,
                y: rect.y + ((p.y - 4) * rect.height) / canvas.height,
            };
        });
    });
    await page.mouse.move(points[0].x, points[0].y);
    await page.mouse.down();
    await page.mouse.move(points[1].x, points[1].y, { steps: 8 });
    await page.mouse.up();
    await page.getByRole("button", { name: "Диапазон H2:I2 — назначить тип", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "СНИЛС", exact: true })).toBeVisible();
    await page.getByRole("menuitem", { name: "Паспорт РФ", exact: true }).click();
    await expect(proposal(page, "H2")).toContainText("Паспорт РФ");
    await expect(proposal(page, "I2")).toContainText("Паспорт РФ");
    await page.getByRole("tab", { name: "Итоговый XLSX" }).click();
    await expectPainted(page, "[PASSPORT_RU_1]");
    await page.getByRole("button", { name: "Принять все оставшиеся" }).click();
    const saved = page.waitForEvent("download");
    await page.getByRole("button", { name: /Только XLSX/ }).click();
    const exported = await JSZip.loadAsync(await readFile(await (await saved).path()));
    const result = decodeWorksheetText(
        await exported.file("xl/worksheets/sheet1.xml")!.async("text"),
    );
    expect(result).toContain("Sample route [SNILS_2]");
    expect(result).toContain("[PASSPORT_RU_1]");
    expect(result).toContain("[PASSPORT_RU_2]");
    expect(result).not.toContain("MASK-A");
    expect(result).not.toContain("MASK-B");
});
