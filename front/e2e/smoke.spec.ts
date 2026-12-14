import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import { attachMaskedPair } from "./masked-pair";

const MASK_DATA = "Данные для маскировки";
const DEMASK_DATA = "Данные для демаскировки";
/** A minimal .docx fixture (one paragraph with a name and a phone). */
const SAMPLE_DOCX = fileURLToPath(new URL("./fixtures/sample.docx", import.meta.url));
/** The same fixture already masked: `Контакты: [PERSON_1], тел [PHONE_1].` */
const SAMPLE_MASKED_DOCX = fileURLToPath(new URL("./fixtures/sample-masked.docx", import.meta.url));

test.beforeEach(async ({ context }) => {
    if (process.env.AUTH_ACCESS_MODE !== "temporary") return;
    const origin = process.env.AUTH_APP_ORIGIN;
    if (!origin) throw new Error("AUTH_APP_ORIGIN is required for temporary local browser checks");
    const response = await context.request.post("/api/auth/temporary", {
        headers: { Origin: origin },
        maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
});

/** Wait for the client dialog before entering a draft into the hydrated editor. */
async function dismissIntro(page: Page): Promise<void> {
    const close = page.getByRole("button", { name: "Закрыть инструкцию", exact: true });
    await close.click();
    await expect(close).toBeHidden();
}

async function openWorkspace(page: Page): Promise<void> {
    await page.goto("/");
    await dismissIntro(page);
}

/** Switch the app mode through the brand dropdown (opens on hover). */
async function switchMode(page: Page, name: string): Promise<void> {
    await page.getByRole("button", { name: /Режим:/ }).hover();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
}

test("страница маскирования загружается с обоими полями", async ({ page }) => {
    await openWorkspace(page);
    await expect(page.getByText("Маскировщик документов")).toBeVisible();
    await expect(page.getByText("Каштанка", { exact: true })).toBeVisible();
    const brandOrder = await page
        .locator(".brand")
        .evaluate((brand) =>
            Array.from(brand.children).map((child) => (child as HTMLElement).className),
        );
    expect(brandOrder.indexOf("brand__name")).toBeLessThan(brandOrder.indexOf("brand__dog"));
    await expect(page.getByRole("img", { name: "Логотип РОСХИМА" })).toBeVisible();
    await expect(
        page.getByRole("img", { name: "Каштанка помогает проверять документы" }),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: MASK_DATA })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Результат маскировки" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Замаскировать" })).toBeVisible();
});

test("чекбокс сумм различим на светлой карточке до выбора", async ({ page }) => {
    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', SAMPLE_DOCX);
    const option = page.getByRole("checkbox", { name: "Суммы", exact: true });
    const control = page
        .locator("label")
        .filter({ has: option })
        .locator('[data-slot="checkbox-control"]');
    await expect(option).toBeVisible();
    const colors = await control.evaluate((element) => {
        const style = getComputedStyle(element);
        return { border: style.borderColor, background: style.backgroundColor };
    });
    expect(colors.border).not.toBe(colors.background);
    expect(colors.border).not.toBe("rgba(0, 0, 0, 0)");
});

test("суммы DOCX находятся в тексте и таблице и скрываются после принятия", async ({ page }) => {
    const JSZip = (await import("jszip")).default;
    const archive = await JSZip.loadAsync(await readFile(SAMPLE_DOCX));
    const sourceXml = await archive.file("word/document.xml")!.async("string");
    const amountParagraph =
        "Сумма: 150 000 руб. (сто пятьдесят тысяч рублей). Сумма без НДС 1 000 руб.; НДС сверху 20% — 200 руб.";
    const cell = (value: string) => `<w:tc><w:p><w:r><w:t>${value}</w:t></w:r></w:p></w:tc>`;
    const row = (values: string[]) => `<w:tr>${values.map(cell).join("")}</w:tr>`;
    const table = `<w:tbl>${row(["Количество", "Цена за ед., руб.", "НДС, руб.", "Итого, руб."])}${row(["2", "1 000", "400", "2 400"])}</w:tbl>`;
    const additions = `<w:p><w:r><w:t xml:space="preserve">${amountParagraph}</w:t></w:r></w:p>${table}`;
    archive.file("word/document.xml", sourceXml.replace("</w:body>", `${additions}</w:body>`));

    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "synthetic-money-review.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: Buffer.from(await archive.generateAsync({ type: "nodebuffer" })),
    });
    const amountCheckbox = page.getByRole("checkbox", { name: "Суммы" });
    await page.getByText("Суммы", { exact: true }).click();
    await expect(amountCheckbox).toBeChecked();
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();

    const amounts = page.locator(".review-card--amount");
    await expect(amounts).toHaveCount(6, { timeout: 15000 });
    const pairedAmount = amounts.filter({ hasText: "сто пятьдесят тысяч рублей" });
    await pairedAmount.locator(".review-card__select").click();
    await expect(pairedAmount).toContainText("цифры и пропись совпадают");
    const vatAmount = amounts.filter({ hasText: "200 руб." });
    await vatAmount.locator(".review-card__select").click();
    await expect(vatAmount).toContainText("проверьте, можно ли восстановить её расчётом");
    await page.getByRole("button", { name: "Принять оставшиеся предложения" }).click();
    await expect(page.getByRole("heading", { name: "Результат готов" })).toBeVisible();
    const resultPreview = page.locator(".docx-review__document");
    await expect(resultPreview).toContainText("[AMOUNT_", { timeout: 15000 });
    const resultText = await resultPreview.innerText();
    expect(resultText).not.toContain("150 000 руб.");
    expect(resultText).not.toContain("200 руб.");
    expect(resultText).not.toContain("1 000");
    expect(resultText).not.toContain("2 400");
});

test("стартовый экран использует инструкцию без Info и раскрывающейся плашки", async ({
    page,
}, testInfo) => {
    await openWorkspace(page);
    const header = page.getByRole("banner");
    const editor = page.getByRole("textbox", { name: MASK_DATA });
    await editor.fill("Синтетический черновик");
    await expect(header.getByRole("button", { name: "Info", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: /Сценарий .*маскировки/ })).toHaveCount(0);
    const formats = header.getByRole("tablist", { name: "Формат документа" });
    await expect(formats).toBeVisible();
    await header.getByRole("button", { name: "Инструкция", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(editor).toHaveValue("Синтетический черновик");
    await switchMode(page, "Демаскировка");
    await expect(header.getByRole("button", { name: "Info", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: /Сценарий .*маскировки/ })).toHaveCount(0);
    await expect(formats.getByRole("tab", { name: /Excel/ })).toBeVisible();
    await switchMode(page, "Маскировка");
    await expect(editor).toHaveValue("Синтетический черновик");
    await page.screenshot({ path: testInfo.outputPath("start-desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(header.getByRole("button", { name: "Инструкция", exact: true })).toBeVisible();
    await expect(formats.getByRole("tab", { name: /Excel/ })).toBeVisible();
    expect(await header.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
    );
    await page.screenshot({ path: testInfo.outputPath("start-mobile.png"), fullPage: true });
});

test("заголовок вкладки следует за режимом", async ({ page }) => {
    await openWorkspace(page);
    await expect(page).toHaveTitle("Каштанка / Маскировка");
    await switchMode(page, "Демаскировка");
    await expect(page).toHaveTitle("Каштанка / Демаскировка");
    await switchMode(page, "Маскировка");
    await expect(page).toHaveTitle("Каштанка / Маскировка");
});

test("первая загрузка следует тёмной системной теме", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await openWorkspace(page);
    await expect(page.locator("html")).toHaveClass(/dark/);
});

test("последний режим восстанавливается после перезагрузки", async ({ page }) => {
    await openWorkspace(page);
    await switchMode(page, "Демаскировка");
    await expect(page).toHaveTitle("Каштанка / Демаскировка");
    await page.reload();
    await dismissIntro(page);
    // The mode is restored after hydration; its controls belong to demasking.
    await expect(page).toHaveTitle("Каштанка / Демаскировка");
    await expect(page.getByRole("button", { name: "Восстановить данные" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Ключи демаскировки" })).toBeVisible();
});

test("на мобильной ширине панели не накладываются друг на друга", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openWorkspace(page);
    // Regression: with 1fr rows the first pane's buttons spilled below its box
    // and landed on the second pane's tab row / «Результат …» label.
    const geometry = await page.evaluate(() => {
        const actions = [...document.querySelectorAll(".editor-pane__actions")].map((x) =>
            x.getBoundingClientRect(),
        );
        const labels = [...document.querySelectorAll(".editor-pane__label")].map((x) =>
            x.getBoundingClientRect(),
        );
        const panes = [...document.querySelectorAll(".editor-pane")].map((x) =>
            x.getBoundingClientRect(),
        );
        return {
            buttonsInsideFirstPane: actions[0].bottom <= panes[0].bottom + 1,
            buttonsBeforeNextLabel: actions[0].bottom <= labels[1].top + 1,
        };
    });
    expect(geometry.buttonsInsideFirstPane).toBe(true);
    expect(geometry.buttonsBeforeNextLabel).toBe(true);
});

test("на мобильной ширине у подписи ввода маскировки нет фиксированной высоты", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openWorkspace(page);
    // The 2.5rem min-height only centres the input label against the result
    // Tabs on desktop; on mobile the Tabs move below, so it is pure dead space.
    const minHeight = await page
        .locator(".editor-pane__label--mask-input")
        .evaluate((x) => getComputedStyle(x).minHeight);
    expect(minHeight).toBe("0px");
});

test("вкладки и кнопки видны сразу, ключи недоступны без маскировки", async ({ page }) => {
    await openWorkspace(page);
    const keysTab = page.getByRole("tab", { name: "Ключи демаскировки" });
    await expect(keysTab).toBeVisible();
    await expect(keysTab).toBeDisabled();
    await expect(page.getByRole("button", { name: "Скачать замаскированный файл" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Скачать ключи восстановления" })).toBeDisabled();
});

test("текст с PII маскируется через /api/mask", async ({ page }) => {
    await openWorkspace(page);
    await page.getByRole("textbox", { name: MASK_DATA }).fill("Иван Петров, тел +7 900 123-45-67");
    await page.getByRole("button", { name: "Замаскировать" }).click();
    // The masked result lands in the result tab, with numbered placeholders.
    await expect
        .poll(async () => page.getByRole("textbox", { name: "Результат" }).inputValue(), {
            timeout: 30000,
        })
        .toContain("[PERSON_1]");
    const stats = page.locator(".editor-pane__stats");
    await expect(stats).toHaveText("2 фрагмента");
    await stats.hover();
    await expect(page.getByRole("tooltip")).toContainText("Физлица: 1 (1 уникальный)");
    await expect(page.getByRole("tooltip")).toContainText("Номера телефонов: 1 (1 уникальный)");
    // The keys tab carries the demasking YAML; both downloads become available.
    await page.getByRole("tab", { name: "Ключи демаскировки" }).click();
    await expect(page.getByRole("textbox", { name: "Ключи демаскировки" })).toHaveValue(
        /Физлица:\s*\n\s+- Иван Петров/,
    );

    // Links and addresses are masked too; a common phrase is not a person.
    await page
        .getByRole("textbox", { name: MASK_DATA })
        .fill(
            "Адрес: г. Москва, ул. Ленина, д. 5. Сайт: https://example.com/path?q=1. " +
                "Это у каждой из Сторон.",
        );
    await page.getByRole("button", { name: "Замаскировать" }).click();
    await expect
        .poll(async () => page.getByRole("textbox", { name: "Результат" }).inputValue(), {
            timeout: 30000,
        })
        .toContain("[LINK_1]");
    const masked = await page.getByRole("textbox", { name: "Результат" }).inputValue();
    expect(masked).toContain("[ADDRESS_1]");
    expect(masked).toContain("у каждой из Сторон");
    expect(masked).not.toContain("[PERSON");
    await expect(page.getByRole("button", { name: "Скачать замаскированный файл" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Скачать ключи восстановления" })).toBeEnabled();
});

test("ручная корректировка меняет тип сущности и зеркально подсвечивает оригинал", async ({
    page,
}) => {
    await openWorkspace(page);
    await page
        .getByRole("textbox", { name: MASK_DATA })
        .fill("Иван Петров, тел +7 900 123-45-67 приходите.");
    await page.getByRole("button", { name: "Замаскировать" }).click();
    const result = page.getByRole("textbox", { name: "Результат" });
    await expect.poll(() => result.inputValue()).toBe("[PERSON_1], тел [PHONE_1] приходите.");

    const bar = page.locator(".correction-bar");
    await expect(bar).toBeVisible();
    await expect(bar.getByRole("button", { name: "[PERSON_1]", exact: true })).toBeVisible();
    await expect(page.locator(".marked-textarea__mirror mark.source-marker")).toHaveCount(2);

    await bar.getByRole("button", { name: "[PERSON_1]", exact: true }).click();
    await bar.locator("select").selectOption("phone");
    await expect(result).toHaveValue("[PHONE_1], тел [PHONE_2] приходите.");

    await page.getByRole("tab", { name: "Ключи демаскировки" }).click();
    await expect(page.getByRole("textbox", { name: "Ключи демаскировки" })).toHaveValue(
        /Номера телефонов:\n  - "Иван Петров"\n  - "\+7 900 123-45-67"/,
    );
    await page.getByRole("tab", { name: "Результат маскировки" }).click();
    await bar.getByRole("button", { name: "Сбросить правки" }).click();
    await expect(result).toHaveValue("[PERSON_1], тел [PHONE_1] приходите.");
});

test("клик по плейсхолдеру: тултип, меню и редактор границ", async ({ page }) => {
    await openWorkspace(page);
    await page
        .getByRole("textbox", { name: MASK_DATA })
        .fill("Иван Петров, тел +7 900 123-45-67 приходите.");
    await page.getByRole("button", { name: "Замаскировать" }).click();
    const result = page.getByRole("textbox", { name: "Результат" });
    await expect.poll(() => result.inputValue()).toBe("[PERSON_1], тел [PHONE_1] приходите.");

    const hit = page.locator(".result-placeholder-hit").first();
    await hit.hover();
    await expect(page.locator(".hover-tooltip")).toHaveText("Иван Петров");

    await hit.click();
    const menu = page.locator(".context-menu");
    await expect(menu).toBeVisible();
    await expect(menu).toContainText("[PERSON_1]");
    await expect(
        menu.getByRole("button", { name: "Подтвердить маскировку выделенного" }),
    ).toBeVisible();
    await expect(menu.getByRole("button", { name: "Отменить маскировку" })).toBeVisible();
    await expect(menu.getByRole("button", { name: "Изменить…" })).toBeVisible();
    await menu.locator("select").selectOption("organization");
    await expect(result).toHaveValue("[ORGANIZATION_1], тел [PHONE_1] приходите.");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    await hit.click();
    await menu.getByRole("button", { name: "Изменить…" }).click();
    const editor = page.locator(".range-editor");
    await expect(editor).toBeVisible();
    await editor.getByRole("button", { name: "+ слово справа" }).click();
    await expect(editor).toContainText("Иван Петров, тел");
    await editor.getByRole("button", { name: "Сохранить" }).click();
    await expect(editor).toHaveCount(0);
    await expect(result).toHaveValue("[ORGANIZATION_1] [PHONE_1] приходите.");
});

test("нет PII — сообщение и неактивные кнопки", async ({ page }) => {
    await openWorkspace(page);
    await page.getByRole("textbox", { name: MASK_DATA }).fill("Просто текст без данных.");
    await page.getByRole("button", { name: "Замаскировать" }).click();
    await expect(page.getByRole("textbox", { name: "Результат" })).toHaveValue(
        "Маскировка не выполнена: в тексте не нашлось чувствительной информации.",
    );
    await expect(page.getByRole("tab", { name: "Ключи демаскировки" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Скачать замаскированный файл" })).toBeDisabled();
});

test("демаскировка восстанавливает текст из ключей", async ({ page }) => {
    await openWorkspace(page);
    // First mask a text and read its keys off the result pane.
    await page.getByRole("textbox", { name: MASK_DATA }).fill("Иван Петров, тел +7 900 123-45-67");
    await page.getByRole("button", { name: "Замаскировать" }).click();
    await expect
        .poll(async () => page.getByRole("textbox", { name: "Результат" }).inputValue(), {
            timeout: 30000,
        })
        .toContain("[PERSON_1]");
    const masked = await page.getByRole("textbox", { name: "Результат" }).inputValue();
    await page.getByRole("tab", { name: "Ключи демаскировки" }).click();
    const keys = await page.getByRole("textbox", { name: "Ключи демаскировки" }).inputValue();

    // Switch to demasking: fill the data tab, then the keys, then demask.
    await switchMode(page, "Демаскировка");
    await page.getByRole("textbox", { name: DEMASK_DATA }).fill(masked);
    await page.getByRole("tab", { name: "Ключи демаскировки" }).click();
    await page.getByRole("textbox", { name: "Ключи демаскировки" }).fill(keys);
    await page.getByRole("button", { name: "Восстановить данные" }).click();
    await expect(page.getByRole("textbox", { name: "Результат демаскировки" })).toHaveValue(
        "Иван Петров, тел +7 900 123-45-67",
    );
    await expect(page.getByRole("button", { name: "Скачать файл" })).toBeEnabled();
});

test("состояние каждого режима сохраняется при переключении", async ({ page }) => {
    await openWorkspace(page);
    await page.getByRole("textbox", { name: MASK_DATA }).fill("черновик маскировки");
    await switchMode(page, "Демаскировка");
    await page.getByRole("textbox", { name: DEMASK_DATA }).fill("черновик демаскировки");
    // Back to masking: the mask draft is still there, and the demask draft is
    // not leaked into it.
    await switchMode(page, "Маскировка");
    await expect(page.getByRole("textbox", { name: MASK_DATA })).toHaveValue("черновик маскировки");
    await switchMode(page, "Демаскировка");
    await expect(page.getByRole("textbox", { name: DEMASK_DATA })).toHaveValue(
        "черновик демаскировки",
    );
});

test("единая загрузка и восстановление видны сразу", async ({ page }) => {
    await openWorkspace(page);
    await switchMode(page, "Демаскировка");
    await expect(
        page.getByRole("button", { name: "Документ и YAML или ZIP-комплект" }),
    ).toBeVisible();
    await expect(page.locator("input[type=file][multiple]")).toHaveCount(1);
    const demask = page.getByRole("button", { name: "Восстановить данные" });
    await expect(demask).toBeVisible();
    await expect(demask).toBeDisabled();
    await page.getByRole("textbox", { name: DEMASK_DATA }).fill("[PERSON_1]");
    await page.getByRole("tab", { name: "Ключи демаскировки" }).click();
    await page.getByRole("textbox", { name: "Ключи демаскировки" }).fill("Физлица:\n  - Иван");
    await expect(demask).toBeEnabled();
});

test("очистка загруженной пары возвращает ввод текста", async ({ page }) => {
    await openWorkspace(page);
    await switchMode(page, "Демаскировка");
    await attachMaskedPair(page);
    await expect(page.getByRole("list", { name: "Выбранные файлы" })).toContainText("masked.docx");
    await page.getByRole("button", { name: "Очистить", exact: true }).click();
    await expect(page.getByRole("textbox", { name: DEMASK_DATA })).toHaveValue("");
});

test("выделение в оригинале само открывает меню сущностей у курсора", async ({ page }) => {
    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', SAMPLE_DOCX);
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await page.locator(".review-card").first().waitFor();
    await page.getByRole("tab", { name: "Оригинал с пометками" }).click();
    const surface = page.locator(".docx-review__document .docx-viewer__surface");
    await surface.waitFor();

    const point = await surface.evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node: Text | null = null;
        while (walker.nextNode()) {
            if ((walker.currentNode as Text).textContent?.includes("Иван Петров")) {
                node = walker.currentNode as Text;
                break;
            }
        }
        if (!node) return null;
        const start = node.textContent?.indexOf("Иван Петров") ?? -1;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + "Иван Петров".length);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        const rect = range.getBoundingClientRect();
        return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
    });
    expect(point).not.toBeNull();
    await surface.dispatchEvent("mouseup", {
        button: 0,
        clientX: point!.x,
        clientY: point!.y,
    });

    const menu = page.locator(".docx-review__manual-popover");
    await expect(menu).toBeVisible();
    await expect(menu).toContainText("Иван Петров");
    await expect(menu.getByRole("menuitem", { name: "Отменить выделение" })).toBeVisible();
    const box = await menu.boundingBox();
    expect(Math.abs(box!.x - point!.x)).toBeLessThan(40);
    await menu.getByRole("menuitem", { name: "Отменить выделение" }).click();
    expect(await page.evaluate(() => window.getSelection()?.isCollapsed ?? true)).toBe(true);
});

test("итоговый DOCX в проверке подсвечивает плейсхолдеры только на экране", async ({ page }) => {
    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', SAMPLE_DOCX);
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await page.locator(".review-card").first().waitFor();
    await page.getByRole("tab", { name: "Итоговый DOCX", exact: true }).click();
    await expect(page.locator(".docx-review__document")).toContainText("[PERSON_1]");

    const marks = page.locator(".docx-review__document mark.docx-marker");
    await expect(marks.first()).toBeVisible({ timeout: 30000 });
    expect(await marks.allInnerTexts()).toContain("[PERSON_1]");

    await page.emulateMedia({ media: "print" });
    const background = await marks
        .first()
        .evaluate((mark) => getComputedStyle(mark).backgroundColor);
    expect(background).toBe("rgba(0, 0, 0, 0)");
    const printDecoration = await marks.first().evaluate((mark) => {
        const style = getComputedStyle(mark);
        return { outline: style.outlineStyle, padding: style.padding, weight: style.fontWeight };
    });
    expect(printDecoration).toEqual({ outline: "none", padding: "0px", weight: "400" });
    await page.emulateMedia({ media: "screen" });
});

test("замаскированный превью подсвечивает плейсхолдеры ровно один раз", async ({ page }) => {
    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', SAMPLE_DOCX);
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await expect(page.locator(".review-card").first()).toBeVisible();
    await page.getByRole("tab", { name: "Итоговый DOCX", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Итоговый DOCX", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.locator(".docx-review__document")).toContainText("[PERSON_1]");
    await page.getByRole("button", { name: "Принять оставшиеся предложения" }).click();
    await expect(page.getByRole("tab", { name: "Итоговый DOCX", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.locator(".docx-review__document")).toContainText("[PERSON_1]");
    await page.emulateMedia({ media: "print" });
    const printStyle = await page
        .locator(".docx-viewer__surface mark.docx-marker")
        .first()
        .evaluate((mark) => getComputedStyle(mark).backgroundColor);
    expect(printStyle).toBe("rgba(0, 0, 0, 0)");
    await page.emulateMedia({ media: "screen" });

    // The viewer switches between source and masked document in the same surface.
    const surfaces = page.locator(".docx-viewer__surface");
    await expect(surfaces).toHaveCount(1);
    const maskedSurface = surfaces.first();
    await expect(maskedSurface.locator("mark.docx-marker").first()).toBeVisible({ timeout: 30000 });

    const info = await maskedSurface.evaluate((surface) => {
        const text = (surface as HTMLElement).innerText;
        const count = (needle: string) => text.split(needle).length - 1;
        return {
            person: count("[PERSON_1]"),
            phone: count("[PHONE_1]"),
            marks: surface.querySelectorAll("mark.docx-marker").length,
        };
    });
    // Each marker once — the highlight must not duplicate them.
    expect(info.person).toBe(1);
    expect(info.phone).toBe(1);
    expect(info.marks).toBe(2);

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: /^Только DOCX/ }).click();
    const download = await downloadPromise;
    const JSZip = (await import("jszip")).default;
    const sourceArchive = await JSZip.loadAsync(await readFile(SAMPLE_DOCX));
    const resultArchive = await JSZip.loadAsync(await readFile(await download.path()));
    const sourceXml = await sourceArchive.file("word/document.xml")!.async("string");
    const resultXml = await resultArchive.file("word/document.xml")!.async("string");
    const highlights = (xml: string) => xml.match(/<w:highlight\b[^>]*\/?\s*>/g) ?? [];
    expect(resultXml).toContain("[PERSON_1]");
    expect(resultXml).not.toContain("docx-marker");
    expect(highlights(resultXml)).toEqual(highlights(sourceXml));
});

test("невалидные ключи помечают поле и блокируют демаскировку", async ({ page }) => {
    await openWorkspace(page);
    await switchMode(page, "Демаскировка");
    await page.getByRole("textbox", { name: DEMASK_DATA }).fill("[PERSON_1]");
    await page.getByRole("tab", { name: "Ключи демаскировки" }).click();
    const keysBox = page.getByRole("textbox", { name: "Ключи демаскировки" });
    await keysBox.fill("Неизвестный раздел:\n  - x");
    await expect(keysBox).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("Некорректный формат.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Восстановить данные" })).toHaveAttribute(
        "aria-disabled",
        "true",
    );
});

test("очистка данных на маскировке убирает сообщение об отсутствии фрагментов", async ({
    page,
}) => {
    await openWorkspace(page);
    await page.getByRole("textbox", { name: MASK_DATA }).fill("Просто текст без данных.");
    await page.getByRole("button", { name: "Замаскировать" }).click();
    await expect(page.getByRole("textbox", { name: "Результат" })).toHaveValue(
        "Маскировка не выполнена: в тексте не нашлось чувствительной информации.",
    );
    await page.getByRole("textbox", { name: MASK_DATA }).fill("");
    await expect(page.getByRole("textbox", { name: "Результат" })).toHaveValue("");
});

test("tooltip маскировки показывает уникальные счётчики по типам", async ({ page }) => {
    await openWorkspace(page);
    await page
        .getByRole("textbox", { name: MASK_DATA })
        .fill("Иван Петров, Иван Петров, ivan@mail.ru, тел +7 900 123-45-67");
    await page.getByRole("button", { name: "Замаскировать" }).click();
    const stats = page.locator(".editor-pane__stats");
    await expect(stats).toBeVisible({ timeout: 30000 });
    await page.keyboard.press("Tab");
    await stats.focus();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toContainText("Физлица:", { timeout: 10000 });
    await expect(tooltip).toContainText("уникальн");
});

test("tooltip демаскировки перечисляет неприменённые ключи", async ({ page }) => {
    await openWorkspace(page);
    await switchMode(page, "Демаскировка");
    await page.getByRole("textbox", { name: DEMASK_DATA }).fill("[PERSON_1] пришёл.");
    await page.getByRole("tab", { name: "Ключи демаскировки" }).click();
    await page
        .getByRole("textbox", { name: "Ключи демаскировки" })
        .fill("Физлица:\n  - Иван Петров\nОрганизации:\n  - ООО «Рога и копыта»");
    const stats = page.locator(".editor-pane__stats");
    await expect(stats).toBeVisible({ timeout: 10000 });
    await page.keyboard.press("Tab");
    await stats.focus();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toContainText("Не применено 1:", { timeout: 10000 });
    await expect(tooltip).toContainText("- ООО «Рога и копыта»;");
});

test("демаскировка файла сообщает неприменённые ключи", async ({ page }) => {
    await openWorkspace(page);
    await switchMode(page, "Демаскировка");
    await attachMaskedPair(page, "\nОрганизации:\n  - ООО «Рога и копыта»");
    await page.getByRole("button", { name: "Восстановить данные" }).click();
    await expect(page.locator(".docx-viewer__surface mark.docx-marker").last()).toBeVisible({
        timeout: 30000,
    });

    const stats = page.locator(".editor-pane__stats");
    await expect(stats).toBeVisible({ timeout: 10000 });
    await page.keyboard.press("Tab");
    await stats.focus();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toContainText("Не применено 1:", { timeout: 10000 });
    await expect(tooltip).toContainText("- ООО «Рога и копыта»;");
});

test("текстовая маскировка через job (202) показывает результат", async ({ page }) => {
    const jobId = "abcdefab-1234-4234-8234-abcdefabcdef";
    const statusUrl = `/api/jobs/${jobId}`;
    const resultUrl = `/api/jobs/${jobId}/result`;

    // Build a one-entry result ZIP the same way the backend does (flat archive).
    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    zip.file(
        "result.json",
        JSON.stringify({
            text: "[PERSON_1]",
            keys: "Физлица:\n  - Иван Петров",
            stats: {
                total: 1,
                occurrences_by_label: { person: 1 },
                unique_by_label: { person: 1 },
            },
        }),
    );
    const resultZip = Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));

    await page.route("**/api/mask", async (route) => {
        await route.fulfill({
            status: 202,
            contentType: "application/json",
            body: JSON.stringify({
                job_id: jobId,
                status: "queued",
                status_url: statusUrl,
                result_url: resultUrl,
            }),
        });
    });
    await page.route(`**${statusUrl}`, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                job_id: jobId,
                status: "succeeded",
                phase: "completed",
                progress: 100,
                attempt: 1,
                error_code: null,
                result_url: resultUrl,
            }),
        });
    });
    await page.route(`**${resultUrl}`, async (route) => {
        await route.fulfill({ status: 200, contentType: "application/zip", body: resultZip });
    });

    await openWorkspace(page);
    await page.getByRole("textbox", { name: MASK_DATA }).fill("Иван Петров");
    await page.getByRole("button", { name: "Замаскировать" }).click();
    await expect(page.getByRole("textbox", { name: "Результат" })).toHaveValue("[PERSON_1]", {
        timeout: 15000,
    });
});

test("активное задание показывает «Отменить задание» и блокирует «Выбрать файл» и шлёт DELETE", async ({
    page,
}) => {
    const jobId = "abcdefab-1234-4234-8234-abcdefabcdef";
    let cancelled = false;
    await page.route("**/api/mask", async (route) => {
        await route.fulfill({
            status: 202,
            contentType: "application/json",
            body: JSON.stringify({
                job_id: jobId,
                status: "queued",
                status_url: `/api/jobs/${jobId}`,
                result_url: `/api/jobs/${jobId}/result`,
            }),
        });
    });
    // Keep the job pending so the Cancel control stays visible.
    await page.route(`**/api/jobs/${jobId}`, async (route) => {
        if (route.request().method() === "DELETE") {
            cancelled = true;
            await route.fulfill({ status: 204, body: "" });
            return;
        }
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                job_id: jobId,
                status: "running",
                phase: "detection",
                progress: 30,
                attempt: 1,
                error_code: null,
                result_url: null,
            }),
        });
    });

    await openWorkspace(page);
    await page.getByRole("textbox", { name: MASK_DATA }).fill("Иван Петров");
    await page.getByRole("button", { name: "Замаскировать" }).click();
    const cancel = page.getByRole("button", { name: "Отменить задание" });
    await expect(cancel).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("button", { name: "Выбрать файл" })).toBeDisabled();
    await cancel.click();
    await expect(cancel).toHaveCount(0);
    expect(cancelled).toBe(true);
});

test("результат маскировки файла требует manifest.json и берёт статистику из него", async ({
    page,
}) => {
    const JSZip = (await import("jszip")).default;
    const manifest = {
        schema_version: 1,
        operation: "mask_file",
        status: "succeeded",
        complete: true,
        masking_ruleset_version: 1,
        exception_config_digest: "digest",
        input: { sha256: "abc", size_bytes: 12 },
        output: {
            document_name: "doc (замаскированный).docx",
            keys_name: "doc (ключи демаскировки).yaml",
        },
        statistics: {
            total_occurrences: 2,
            occurrences_by_label: { person: 1, email: 1 },
            unique_by_label: { person: 1, email: 1 },
        },
        coverage: {
            processed_parts: ["main_document", "footnotes"],
            unprocessed_text_parts: [],
            rejected_parts: [],
            raster_image_ocr: "not_performed",
        },
        cache: { hit: false, namespace_version: 1 },
    };
    const zip = new JSZip();
    zip.file("doc (замаскированный).docx", await readFile(SAMPLE_MASKED_DOCX));
    zip.file("doc (ключи демаскировки).yaml", "Физлица:\n  - Иван Петров");
    zip.file("manifest.json", JSON.stringify(manifest));
    const archive = Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));

    await page.route("**/api/review-docx", async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify([
                {
                    id: "word/document.xml:0:11:22",
                    part: "word/document.xml",
                    category: "main_document",
                    container_index: 0,
                    paragraph_index: 0,
                    container_text: "Контакты: Иван Петров, тел +7 900 123-45-67.",
                    node_ranges: [{ node_index: 0, start: 11, end: 22 }],
                    label: "person",
                    text: "Иван Петров",
                    start: 11,
                    end: 22,
                },
            ]),
        });
    });
    await page.route("**/api/apply-review", async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/zip",
            headers: { "Content-Disposition": 'attachment; filename="doc (замаскированный).zip"' },
            body: archive,
        });
    });

    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', SAMPLE_DOCX);
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await expect(page.getByRole("button", { name: "Подготовить письмо" })).toHaveCount(0);
    await page.getByRole("button", { name: "Принять оставшиеся предложения" }).click();
    const counts = page.getByLabel("Применённые типы", { exact: true });
    await expect(counts).toContainText("Физлица — 1");
    await expect(counts).toContainText("Email — 1");
    await expect(page.getByRole("button", { name: /^Только ключи/ })).toBeEnabled();
    await page.emulateMedia({ media: "print" });
    await expect(page.locator(".app-header")).toBeHidden();
    await expect(page.locator(".docx-review__sidebar")).toBeHidden();
    await page.emulateMedia({ media: "screen" });

    // A missing/malformed manifest is a clear result error, never "0 entities".
    const badZip = new JSZip();
    badZip.file("doc (замаскированный).docx", await readFile(SAMPLE_MASKED_DOCX));
    badZip.file("doc (ключи демаскировки).yaml", "Физлица:\n  - Иван Петров");
    const badArchive = Buffer.from(await badZip.generateAsync({ type: "nodebuffer" }));
    await page.unroute("**/api/apply-review");
    await page.route("**/api/apply-review", async (route) => {
        await route.fulfill({ status: 200, contentType: "application/zip", body: badArchive });
    });
    await page.getByRole("button", { name: "Выбрать другой файл" }).click();
    await page.setInputFiles('input[type="file"][accept*=".docx"]', SAMPLE_DOCX);
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await page.getByRole("button", { name: "Принять оставшиеся предложения" }).click();
    await expect(page.getByRole("button", { name: /^Только DOCX/ })).toBeDisabled();
    await page.getByRole("tab", { name: "Шаг 2", exact: true }).click();
    await expect(page.getByText(/отчёт о результате/i)).toBeVisible({ timeout: 15000 });
});

test("DOCX рецензирование применяет только принятые предложения", async ({ page }) => {
    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', SAMPLE_DOCX);
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();

    const cards = page.locator(".review-card");
    await expect(cards.first()).toBeVisible({ timeout: 15000 });
    const phase = page.locator(".docx-review__phase");
    await expect(phase).toHaveClass(/card--secondary/);
    await expect(phase).toHaveCSS("border-top-width", "0px");
    await expect(phase).toContainText("ШАГ 2");
    await expect(phase).toContainText("Проверка найденных чувствительных данных");
    const filter = page.getByRole("button", { name: "Фильтр по типу" });
    await expect(filter).toHaveClass(/button--tertiary/);
    await filter.click();
    await page.getByRole("menuitemradio", { name: "Физлица", exact: true }).click();
    await expect(cards).toHaveCount(1);
    await filter.click();
    await page.getByRole("menuitemradio", { name: "Все типы", exact: true }).click();
    const step = (number: number) => page.getByRole("tab", { name: `Шаг ${number}`, exact: true });
    await step(1).click();
    await expect(page.getByRole("heading", { name: "Документ проверен" })).toBeVisible();
    await expect(cards).toHaveCount(0);
    await step(2).click();
    await expect(cards.first()).toBeVisible();
    const decisionColors = await cards
        .first()
        .locator(".review-card__actions")
        .evaluate((actions) =>
            Array.from(actions.querySelectorAll("button"))
                .slice(0, 2)
                .map((button) => {
                    const style = getComputedStyle(button);
                    return { background: style.backgroundColor, foreground: style.color };
                }),
        );
    expect(decisionColors).toHaveLength(2);
    expect(decisionColors[0]?.background).not.toBe(decisionColors[1]?.background);
    expect(decisionColors.every((color) => color.background !== "rgba(0, 0, 0, 0)")).toBe(true);
    await expect(
        page.getByRole("tab", { name: "Оригинал с пометками", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await cards.nth(1).locator(".review-card__select").hover();
    await expect(cards.nth(1)).toHaveCSS("outline-width", "1px");
    await expect(cards.nth(1)).toHaveCSS("outline-style", "solid");
    await page.locator(".docx-viewer__surface").evaluate((surface) => {
        (
            surface as HTMLElement & {
                scrollTo: (options?: ScrollToOptions | number, y?: number) => void;
            }
        ).scrollTo = function (options) {
            (this as HTMLElement).dataset.reviewScrollTop =
                typeof options === "number" ? String(options) : String(options?.top);
            (this as HTMLElement).dataset.reviewScrollBehavior =
                typeof options === "number" ? "auto" : String(options?.behavior);
        };
    });
    await cards.nth(1).scrollIntoViewIfNeeded();
    const secondCardBox = await cards.nth(1).boundingBox();
    expect(secondCardBox).not.toBeNull();
    await page.mouse.click(
        secondCardBox!.x + secondCardBox!.width - 10,
        secondCardBox!.y + secondCardBox!.height - 3,
    );
    const activeCard = page.locator(".review-card.is-selected");
    await expect(activeCard).toHaveCount(1);
    await expect(activeCard).toHaveCSS("outline-width", "2px");
    await expect(activeCard).toHaveCSS("outline-style", "solid");
    await expect
        .poll(() => page.locator(".docx-viewer__surface").getAttribute("data-review-scroll-top"))
        .not.toBeNull();
    await expect(page.locator(".docx-viewer__surface")).toHaveAttribute(
        "data-review-scroll-behavior",
        "smooth",
    );
    await cards.nth(1).locator(".review-card__select").click();
    const actionRows = await cards
        .first()
        .locator(".review-card__actions .button")
        .evaluateAll((buttons) =>
            buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
        );
    expect(new Set(actionRows).size).toBe(1);
    await cards.first().getByRole("button", { name: "Отклонить" }).click();
    await expect(page.locator(".review-card--rejected")).toContainText("Отклонено");
    const nextPending = page.locator(".review-card--pending").first();
    await expect(nextPending).toHaveClass(/is-selected/);
    await expect(nextPending).toHaveCSS("outline-width", "2px");
    await expect(nextPending).toBeVisible();
    await expect(nextPending.getByRole("button", { name: "Принять" })).toBeVisible();
    await expect(nextPending.getByRole("button", { name: "Отклонить" })).toBeVisible();
    await expect(nextPending.getByRole("button", { name: "Изменить фрагмент" })).toBeVisible();
    await page.getByRole("button", { name: "Принять оставшиеся предложения" }).click();
    await expect(page.getByRole("heading", { name: "Результат готов" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Переход между шагами" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Итоговый DOCX", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(
        page.locator(".docx-review__document mark.docx-marker").filter({ hasText: "[PHONE_1]" }),
    ).toBeVisible();
    await step(2).click();
    await expect(page.locator(".docx-review__phase")).toContainText("ШАГ 2");
    const acceptedStack = page.getByRole("button", { name: /Принятые предложения/ });
    await expect(acceptedStack).toBeVisible();
    await expect(page.locator(".review-card--accepted")).toHaveCount(0);
    await acceptedStack.click();
    await expect(page.locator(".review-card--accepted").first()).toBeVisible();
    await page.getByRole("tab", { name: "Итоговый DOCX", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Итоговый DOCX", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.locator(".docx-review__document")).toContainText("[PHONE_1]");
    await expect(page.locator(".docx-review__document")).toContainText("Иван Петров");
    await expect(
        page.locator(".docx-review__document mark.docx-marker").filter({ hasText: "[PHONE_1]" }),
    ).toBeVisible();
    await step(3).click();
    const downloadDocument = page.getByRole("button", { name: /Только DOCX/ });
    await expect(downloadDocument).toHaveClass(/button--tertiary/);
    await expect(downloadDocument).toBeEnabled();

    const downloadPromise = page.waitForEvent("download");
    await downloadDocument.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/замаскированный\)\.docx$/);

    await page.evaluate(() => {
        window.print = () => {
            document.documentElement.dataset.printRequested = "true";
        };
        window.open = (url) => {
            document.documentElement.dataset.mailDraft = String(url);
            return null;
        };
    });
    await page.getByRole("button", { name: "Печать", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-print-requested", "true");
    const emailDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Подготовить письмо" }).click();
    expect((await emailDownload).suggestedFilename()).toBe(download.suggestedFilename());
    await expect(page.locator("html")).toHaveAttribute("data-mail-draft", /^mailto:\?subject=/);

    await page.getByRole("button", { name: "Выбрать другой файл" }).click();
    const wordInput = page.locator('input[type="file"][accept*=".docx"]');
    const officeTab = page.getByRole("tab", { name: /Word \/ Excel/ });
    await expect(officeTab).toHaveAttribute("aria-selected", "true");
    await expect(wordInput).toHaveAttribute("accept", /\.xlsx/);
    await expect(wordInput).toHaveValue("");
    await expect(page.getByRole("textbox", { name: MASK_DATA })).toHaveValue("");
    await expect(page.getByRole("tab", { name: "Ключи демаскировки" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Скачать замаскированный файл" })).toBeDisabled();
    await switchMode(page, "Демаскировка");
    await expect(
        page.getByRole("button", { name: "Документ и YAML или ZIP-комплект", exact: true }),
    ).toBeVisible();
    await expect(officeTab).toBeVisible();
    await switchMode(page, "Маскировка");

    await wordInput.setInputFiles(SAMPLE_DOCX);
    await expect(
        page.getByRole("button", {
            name: "Начать анализ",
            exact: true,
        }),
    ).toBeEnabled();
    await expect(page.getByRole("tab", { name: "Ключи демаскировки" })).toHaveCount(0);
});

test("выбор другого файла закрывает DOCX во время подготовки результата", async ({ page }) => {
    const releasePreview = Promise.withResolvers<void>();
    const lateError = "Тестовая ошибка предыдущего документа.";
    await page.route("**/api/review-docx", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/apply-review", async (route) => {
        await releasePreview.promise;
        await route.fulfill({ status: 500, json: { detail: lateError } });
    });

    await openWorkspace(page);
    const wordInput = page.locator('input[type="file"][accept*=".docx"]');
    const start = page.getByRole("button", {
        name: "Начать анализ",
        exact: true,
    });
    await wordInput.setInputFiles(SAMPLE_DOCX);
    const previewRequest = page.waitForRequest("**/api/apply-review");

    try {
        await start.click();
        await previewRequest;
        await expect(page.getByRole("tab", { name: "Шаг 3", exact: true })).toHaveAttribute(
            "aria-selected",
            "true",
        );
        await page.getByRole("button", { name: "Выбрать другой файл" }).click();
        await expect(page.getByRole("tab", { name: /Word \/ Excel/ })).toBeVisible();
        await wordInput.setInputFiles(SAMPLE_DOCX);
    } finally {
        releasePreview.resolve();
    }
    // Source replacement can abort the pending request before the delayed response arrives.
    const request = await previewRequest;
    const response = await request.response();
    if (response) {
        expect(response.status()).toBe(500);
        await response.finished();
    } else {
        expect(request.failure()?.errorText).toMatch(/ABORTED|CANCELLED/i);
    }
    await page.evaluate(
        () =>
            new Promise<void>((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
    );
    await expect(start).toBeEnabled();
    await expect(page.getByText(lateError)).toHaveCount(0);
});

test("принятие ФИО распространяется на все одинаковые вхождения", async ({ page }) => {
    const JSZip = (await import("jszip")).default;
    const archive = await JSZip.loadAsync(await readFile(SAMPLE_DOCX));
    const documentXml = await archive.file("word/document.xml")!.async("string");
    const repeatedParagraphs = Array.from(
        { length: 2 },
        () => "<w:p><w:r><w:t>Иван Петров подписал документ.</w:t></w:r></w:p>",
    ).join("");
    const filler = Array.from(
        { length: 50 },
        () => "<w:p><w:r><w:t>Дополнительные условия договора.</w:t></w:r></w:p>",
    ).join("");
    archive.file(
        "word/document.xml",
        documentXml
            .replace("Контакты: Иван Петров, тел +7 900 123-45-67.", "Контакты: Иван Петров.")
            .replace(
                "</w:body>",
                `${repeatedParagraphs}${filler}<w:p><w:r><w:t>Телефон: +7 901 555-12-34.</w:t></w:r></w:p></w:body>`,
            ),
    );

    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "repeated-names.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: Buffer.from(await archive.generateAsync({ type: "nodebuffer" })),
    });
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    const repeatedName = page
        .locator(".review-card--pending")
        .filter({ hasText: "Иван Петров" })
        .first();
    await expect(repeatedName).toBeVisible({ timeout: 15000 });
    await expect(repeatedName).toContainText("Совпадающих вхождений: 3");
    await repeatedName.getByRole("button", { name: "Принять" }).click();
    await expect(
        page.locator(".review-card--pending").filter({ hasText: "Иван Петров" }),
    ).toHaveCount(0);
    const nextPending = page.locator(".review-card--pending").first();
    await expect(nextPending).toHaveClass(/is-selected/);
    await expect(nextPending).toContainText("+7 901 555-12-34");
    await expect(page.getByRole("tab", { name: "Оригинал с пометками" })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    const selectedMarker = page.locator(
        ".docx-viewer__surface mark.docx-review-marker.is-selected",
    );
    await expect(selectedMarker).toContainText("+7 901 555-12-34");
    await expect
        .poll(() =>
            page.locator(".docx-viewer__surface").evaluate((surface, marker) => {
                const selected = surface.querySelector<HTMLElement>(marker);
                if (!selected) return Number.POSITIVE_INFINITY;
                const surfaceRect = surface.getBoundingClientRect();
                const markerRect = selected.getBoundingClientRect();
                return Math.abs(
                    markerRect.top +
                        markerRect.height / 2 -
                        (surfaceRect.top + surface.clientTop + surface.clientHeight / 2),
                );
            }, "mark.docx-review-marker.is-selected"),
        )
        .toBeLessThan(90);
    await page.getByRole("tab", { name: "Итоговый DOCX", exact: true }).click();
    await expect(page.locator(".docx-review__document")).toContainText("[PERSON_", {
        timeout: 10000,
    });
    await expect(page.locator(".docx-review__document")).toContainText("[PERSON_1]");
    const renderedText = await page.locator(".docx-viewer__surface").innerText();
    expect(renderedText.match(/\[PERSON_1\]/g)).toHaveLength(3);
});

test("смена типа фрагмента требует ручного подтверждения", async ({ page }) => {
    const JSZip = (await import("jszip")).default;
    const containerText = "Московский государственный технический университет им. Н.Э. Баумана";
    const start = containerText.indexOf("Баумана");
    const archive = new JSZip();
    const sourceArchive = await JSZip.loadAsync(await readFile(SAMPLE_DOCX));
    const sourceXml = await sourceArchive.file("word/document.xml")!.async("string");
    sourceArchive.file(
        "word/document.xml",
        sourceXml.replace(
            /<w:p[ >][\s\S]*?<\/w:p>/,
            `<w:p><w:r><w:t>${containerText}</w:t></w:r></w:p>`,
        ),
    );
    archive.file(
        "doc (замаскированный).docx",
        await sourceArchive.generateAsync({ type: "nodebuffer" }),
    );
    archive.file(
        "doc (ключи демаскировки).yaml",
        "Организации:\n  - Московский государственный технический университет им. Н.Э. Баумана",
    );
    archive.file(
        "manifest.json",
        JSON.stringify({
            schema_version: 1,
            operation: "mask_file",
            status: "succeeded",
            complete: true,
            masking_ruleset_version: 1,
            exception_config_digest: "digest",
            input: { sha256: "abc", size_bytes: 12 },
            output: {
                document_name: "doc (замаскированный).docx",
                keys_name: "doc (ключи демаскировки).yaml",
            },
            statistics: { total_occurrences: 1, occurrences_by_label: { organization: 1 } },
            coverage: {
                processed_parts: ["main_document"],
                unprocessed_text_parts: [],
                rejected_parts: [],
                raster_image_ocr: "not_performed",
            },
            cache: { hit: false, namespace_version: 1 },
        }),
    );
    const resultArchive = Buffer.from(await archive.generateAsync({ type: "nodebuffer" }));
    let lastAppliedLabel = "";

    await page.route("**/api/review-docx", async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify([
                {
                    id: `word/document.xml:0:${start}:${containerText.length}`,
                    part: "word/document.xml",
                    category: "main_document",
                    container_index: 0,
                    paragraph_index: 0,
                    container_text: containerText,
                    node_ranges: [{ node_index: 0, start, end: containerText.length }],
                    label: "person",
                    text: containerText.slice(start),
                    start,
                    end: containerText.length,
                },
            ]),
        });
    });
    await page.route("**/api/apply-review", async (route) => {
        const body = route.request().postData() ?? "";
        const match = body.match(/name="decisions"\r\n\r\n([^\r\n]+)/);
        if (match) {
            const decisions = JSON.parse(match[1]) as Array<{ label: string }>;
            lastAppliedLabel = decisions[0]?.label ?? "";
        }
        await route.fulfill({ status: 200, contentType: "application/zip", body: resultArchive });
    });

    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "university.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: Buffer.from(await sourceArchive.generateAsync({ type: "nodebuffer" })),
    });
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    const card = page.locator(".review-card--person");
    await expect(card).toBeVisible({ timeout: 15000 });
    await page.getByRole("tab", { name: "Итоговый DOCX", exact: true }).click();
    await card.locator(".review-card__select").click();
    await card.getByRole("button", { name: "Изменить фрагмент" }).click();
    for (let word = 0; word < 10; word += 1) {
        await card.getByRole("button", { name: "+ слово слева" }).click();
    }
    const typeEditor = card.locator(".review-card__type-editor");
    await typeEditor.getByRole("button").first().click();
    await page.getByRole("menuitemradio", { name: "Организации" }).click();
    await expect(card).toContainText("Физлица");
    await expect(card).toContainText(containerText);
    await expect.poll(() => lastAppliedLabel).toBe("person");
    await typeEditor.getByRole("button", { name: "Подтвердить тип" }).click();
    const organizationCard = page.locator(".review-card--organization");
    await expect(organizationCard).toContainText(containerText);
    await expect(organizationCard).toContainText("Организации");
    await page.getByRole("tab", { name: "Итоговый DOCX", exact: true }).click();
    await expect.poll(() => lastAppliedLabel).toBe("organization");
});

test("поиск по документу находит варианты регистра и принимает все совпадения выбранного типа", async ({
    page,
}) => {
    const JSZip = (await import("jszip")).default;
    const sourceArchive = await JSZip.loadAsync(await readFile(SAMPLE_DOCX));
    const xml = await sourceArchive.file("word/document.xml")!.async("string");
    const firstParagraphIndex = (xml.match(/<w:p(?:\s|>)/g) ?? []).length;
    const extraParagraphs = ["Каштанов подписал.", "КАШТАНОВ одобрил."].map(
        (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`,
    );
    sourceArchive.file(
        "word/document.xml",
        xml.replace("</w:body>", `${extraParagraphs.join("")}</w:body>`),
    );
    const source = Buffer.from(await sourceArchive.generateAsync({ type: "nodebuffer" }));
    const candidates = ["Каштанов подписал.", "КАШТАНОВ одобрил."].map((containerText, index) => ({
        id: `word/document.xml:${index}:0:8`,
        part: "word/document.xml",
        category: "main_document",
        container_index: index,
        paragraph_index: firstParagraphIndex + index,
        container_text: containerText,
        node_ranges: [{ node_index: 0, start: 0, end: 8 }],
        label: "organization",
        text: containerText.slice(0, 8),
        start: 0,
        end: 8,
    }));
    const resultArchive = new JSZip();
    resultArchive.file("search (замаскированный).docx", source);
    resultArchive.file("search (ключи демаскировки).yaml", "Организации:\n  - Каштанов\n");
    resultArchive.file(
        "manifest.json",
        JSON.stringify({
            schema_version: 1,
            operation: "mask_file",
            status: "succeeded",
            complete: true,
            masking_ruleset_version: 1,
            exception_config_digest: "digest",
            input: { sha256: "abc", size_bytes: source.byteLength },
            output: {
                document_name: "search (замаскированный).docx",
                keys_name: "search (ключи демаскировки).yaml",
            },
            statistics: { total_occurrences: 2, occurrences_by_label: { organization: 2 } },
            coverage: {
                processed_parts: ["main_document"],
                unprocessed_text_parts: [],
                rejected_parts: [],
                raster_image_ocr: "not_performed",
            },
            cache: { hit: false, namespace_version: 1 },
        }),
    );
    const resultBytes = Buffer.from(await resultArchive.generateAsync({ type: "nodebuffer" }));
    let applied: Array<{ label: string; accepted: boolean }> = [];

    await page.route("**/api/review-docx", async (route) => {
        await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    });
    await page.route("**/api/review-search", async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(candidates),
        });
    });
    await page.route("**/api/apply-review", async (route) => {
        const body = route.request().postData() ?? "";
        const match = body.match(/name="decisions"\r\n\r\n([^\r\n]+)/);
        if (match) applied = JSON.parse(match[1]) as typeof applied;
        await route.fulfill({ status: 200, contentType: "application/zip", body: resultBytes });
    });

    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "search.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: source,
    });
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await page.getByRole("tab", { name: "Шаг 2", exact: true }).click();
    const searchToggle = page.getByRole("button", { name: "Поиск по документу" });
    await expect(searchToggle).toHaveAttribute("aria-expanded", "false");
    await searchToggle.click();
    await expect(searchToggle).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("textbox", { name: "Искать текст по документу" }).fill("каштанов");
    await page.getByRole("button", { name: "Тип найденных совпадений" }).click();
    await page.getByRole("menuitemradio", { name: "Организации" }).click();
    await page.getByRole("button", { name: "Найти", exact: true }).click();
    await expect(page.locator(".docx-review-marker")).toHaveCount(2);
    await expect(searchToggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("textbox", { name: "Искать текст по документу" })).toHaveCount(0);
    await page.getByRole("button", { name: "Маскировать", exact: true }).click();
    await expect.poll(() => applied.length).toBe(2);
    expect(applied.map(({ label, accepted }) => ({ label, accepted }))).toEqual([
        { label: "organization", accepted: true },
        { label: "organization", accepted: true },
    ]);
    await expect(page.getByText("Добавлено и принято совпадений: 2.")).toBeVisible();
});

test("изменённые границы ФИО синхронизируются с повторными вхождениями", async ({ page }) => {
    const JSZip = (await import("jszip")).default;
    const archive = await JSZip.loadAsync(await readFile(SAMPLE_DOCX));
    const documentXml = await archive.file("word/document.xml")!.async("string");
    const repeatedParagraphs = Array.from(
        { length: 2 },
        () => "<w:p><w:r><w:t>Контракт Иван Петров подписал документ.</w:t></w:r></w:p>",
    ).join("");
    archive.file(
        "word/document.xml",
        documentXml.replace("</w:body>", `${repeatedParagraphs}</w:body>`),
    );

    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "edited-repeated-names.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: Buffer.from(await archive.generateAsync({ type: "nodebuffer" })),
    });
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    const repeatedNames = page.locator(".review-card--pending").filter({ hasText: "Иван Петров" });
    await expect(repeatedNames).toHaveCount(3, { timeout: 15000 });
    const repeatedName = repeatedNames.nth(1);
    await repeatedName.locator(".review-card__select").click();
    const activeName = page.locator(".review-card.is-selected");
    await activeName.getByRole("button", { name: "Изменить фрагмент" }).click();
    await activeName.getByRole("button", { name: "+ слово слева" }).click();
    await expect(activeName).toContainText("Контракт Иван Петров");
    await expect(activeName).toHaveClass(/review-card--pending/);
    await expect(activeName.getByRole("button", { name: "Принять" })).toBeVisible();
    await expect(page.locator(".review-card--accepted")).toHaveCount(0);
    await activeName.getByRole("button", { name: "Принять" }).click();
    await expect(
        page.locator(".review-card--pending").filter({ hasText: "Контракт Иван Петров" }),
    ).toHaveCount(0);
    await page.getByRole("tab", { name: "Итоговый DOCX", exact: true }).click();
    await expect(page.locator(".docx-review__document")).toContainText("[PERSON_", {
        timeout: 10000,
    });
    const renderedText = await page
        .locator(".docx-review__document")
        .evaluate((element) => element.textContent ?? "");
    expect(renderedText.match(/\[PERSON_\d+\] подписал документ\./g)).toHaveLength(2);
});

test("переключатель итогового DOCX остаётся доступен после решения", async ({ page }) => {
    const previewRequests: string[] = [];
    page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/apply-review")
            previewRequests.push(request.url());
    });
    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', SAMPLE_DOCX);
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    const first = page.locator(".review-card--pending").first();
    await expect(first).toBeVisible({ timeout: 15000 });
    await page.getByRole("tab", { name: "Итоговый DOCX", exact: true }).click();
    await expect(page.locator(".docx-review__document")).toContainText("[PHONE_1]");
    const requestsBefore = previewRequests.length;
    await first.getByRole("button", { name: "Принять" }).click();

    const resultToggle = page.getByRole("tab", { name: "Итоговый DOCX", exact: true });
    await expect(resultToggle).toBeEnabled();
    await resultToggle.click();
    await expect(page.locator(".docx-review__document")).toContainText("[PHONE_1]", {
        timeout: 15000,
    });
    // A changed decision invalidates the first preview. Opening it regenerates it once.
    expect(previewRequests).toHaveLength(requestsBefore + 1);
    await page.getByRole("tab", { name: "Оригинал с пометками" }).click();
    await resultToggle.click();
    await expect(page.locator(".docx-review__document")).toContainText("[PHONE_1]");
    expect(previewRequests).toHaveLength(requestsBefore + 1);
});

test("большой DOCX проходит рецензирование и экспорт через очередь заданий", async ({ page }) => {
    const JSZip = (await import("jszip")).default;
    const archive = await JSZip.loadAsync(await readFile(SAMPLE_DOCX));
    const documentXml = await archive.file("word/document.xml")!.async("string");
    const repeatedParagraphs = Array.from(
        { length: 205 },
        (_, index) =>
            `<w:p><w:r><w:t>Пункт ${index}: Контакты Иван Петров +7 900 123-45-67</w:t></w:r></w:p>`,
    ).join("");
    archive.file(
        "word/document.xml",
        documentXml.replace("</w:body>", `${repeatedParagraphs}</w:body>`),
    );
    const largeDocx = Buffer.from(await archive.generateAsync({ type: "nodebuffer" }));

    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "large-review.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: largeDocx,
    });
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await expect(page.locator(".review-card").first()).toBeVisible({ timeout: 90000 });
    await expect(page.getByRole("tab", { name: "Итоговый DOCX", exact: true })).toBeEnabled({
        timeout: 90000,
    });
});

test("выделенный текст можно добавить в предложения через контекстное меню", async ({ page }) => {
    const JSZip = (await import("jszip")).default;
    const previewArchive = new JSZip();
    previewArchive.file("review (замаскированный).docx", await readFile(SAMPLE_MASKED_DOCX));
    previewArchive.file("review (ключи демаскировки).yaml", "Организации:\n  - Контакты");
    previewArchive.file(
        "manifest.json",
        JSON.stringify({
            schema_version: 1,
            operation: "mask_file",
            status: "succeeded",
            complete: true,
            masking_ruleset_version: 1,
            exception_config_digest: "test",
            input: { sha256: "test", size_bytes: 1 },
            output: {
                document_name: "review (замаскированный).docx",
                keys_name: "review (ключи демаскировки).yaml",
            },
            statistics: { total_occurrences: 1, occurrences_by_label: {}, unique_by_label: {} },
            coverage: {
                processed_parts: ["main_document"],
                unprocessed_text_parts: [],
                rejected_parts: [],
                raster_image_ocr: "not_performed",
            },
            cache: { hit: false, namespace_version: 1 },
        }),
    );
    const archive = Buffer.from(await previewArchive.generateAsync({ type: "nodebuffer" }));
    await page.route("**/api/apply-review", async (route) => {
        await route.fulfill({ status: 200, contentType: "application/zip", body: archive });
    });
    await page.route("**/api/review-selection", async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                id: "word/document.xml:0:0:9",
                part: "word/document.xml",
                category: "main_document",
                container_index: 0,
                paragraph_index: 0,
                container_text: "Контакты: Иван Петров, тел +7 900 123-45-67.",
                node_ranges: [{ node_index: 0, start: 0, end: 9 }],
                label: "organization",
                text: "Контакты",
                start: 0,
                end: 9,
            }),
        });
    });
    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', SAMPLE_DOCX);
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await expect(
        page.getByRole("tab", { name: "Оригинал с пометками", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    // Highlight insertion rewrites text nodes. Wait for it before constructing the Range.
    await expect(
        page.locator(".docx-viewer__surface mark.docx-review-marker").first(),
    ).toBeVisible();

    await page.locator(".docx-viewer__surface").evaluate((surface) => {
        const paragraph = surface.querySelector("p");
        if (!paragraph) throw new Error("Synthetic paragraph missing");
        const walker = document.createTreeWalker(paragraph!, NodeFilter.SHOW_TEXT);
        let textNode = walker.nextNode() as Text | null;
        while (textNode && !textNode.data.includes("Контакты"))
            textNode = walker.nextNode() as Text;
        if (!textNode) throw new Error("Synthetic paragraph text missing");
        const start = textNode.data.indexOf("Контакты");
        const range = document.createRange();
        range.setStart(textNode, start);
        range.setEnd(textNode, start + "Контакты".length);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        paragraph.dispatchEvent(
            new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: 120,
                clientY: 120,
            }),
        );
    });
    await page
        .getByRole("menu", { name: "Тип чувствительных данных" })
        .getByRole("menuitem", { name: "Организации" })
        .click();
    const manualCard = page.locator(".review-card--organization");
    await expect(manualCard).toContainText("Контакты");
    await expect(manualCard).toContainText("На проверке");
    const resultToggle = page.getByRole("tab", { name: "Итоговый DOCX", exact: true });
    await expect(resultToggle).toBeEnabled();
    await resultToggle.click();
    await expect(page.locator(".docx-review__document")).toContainText(
        "Предпросмотр точного DOCX, который будет скачан.",
        { timeout: 15000 },
    );
});

test("мобильный экран рецензирования укладывает документ и список в ширину экрана", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openWorkspace(page);
    await page.setInputFiles('input[type="file"][accept*=".docx"]', SAMPLE_DOCX);
    await page
        .getByRole("button", {
            name: "Начать анализ",
            exact: true,
        })
        .click();
    await expect(page.locator(".review-card").first()).toBeVisible({ timeout: 15000 });

    const layout = await page.evaluate(() => {
        const documentPane = document
            .querySelector(".docx-review__document")
            ?.getBoundingClientRect();
        const sidebar = document.querySelector(".docx-review__sidebar")?.getBoundingClientRect();
        const header = document.querySelector(".app-header") as HTMLElement | null;
        return {
            documentFits: documentPane !== undefined && documentPane.right <= window.innerWidth + 1,
            sidebarFits: sidebar !== undefined && sidebar.right <= window.innerWidth + 1,
            panesStacked:
                documentPane !== undefined &&
                sidebar !== undefined &&
                sidebar.top >= documentPane.bottom,
            headerFits: header !== null && header.scrollWidth <= header.clientWidth + 1,
        };
    });
    expect(layout.documentFits).toBe(true);
    expect(layout.sidebarFits).toBe(true);
    expect(layout.panesStacked).toBe(true);
    expect(layout.headerFits).toBe(true);
});
