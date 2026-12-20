import { expect, test, type Page } from "@playwright/test";

import { DEMASK_DATA, MASK_DATA, switchMode } from "./_helpers";
import { expectNoWcagViolations } from "./helpers/a11y";
import { DATA_FILE_INPUT } from "./helpers/selectors";

const sample = (name: string, value = "EXAMPLE") => ({
    name,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(value),
});

async function drop(page: Page, names: string[]) {
    const dataTransfer = await page.evaluateHandle((files) => {
        const transfer = new DataTransfer();
        for (const name of files) transfer.items.add(new File(["EXAMPLE"], name));
        return transfer;
    }, names);
    const target = page.locator(".upload-dropzone");
    try {
        await target.dispatchEvent("dragenter", { dataTransfer });
        await expect(target).toHaveAttribute("data-dragging", "true");
        await target.dispatchEvent("drop", { dataTransfer });
    } finally {
        await dataTransfer.dispose();
    }
}

test("форматы переключаются с клавиатуры и сохраняют текст, выбор PDF и ZIP не отправляет файл", async ({
    page,
}) => {
    const writes: string[] = [];
    page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/"))
            writes.push(request.method());
    });
    await page.goto("/");
    const field = page.getByRole("textbox", { name: MASK_DATA });
    await field.fill("Сохранить черновик");
    const office = page.getByRole("radio", { name: "Word / Excel" });
    await expect(office).toBeChecked();
    await office.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "ZIP · Пакет" })).toBeFocused();
    await page.keyboard.press("Space");
    await expect(page.getByRole("radio", { name: "ZIP · Пакет" })).toBeChecked();
    await expect(page.getByRole("heading", { name: "Пакет документов" })).toBeVisible();
    await drop(page, ["sample.zip"]);
    await expect(page.getByRole("list", { name: "Выбранные файлы" })).toContainText("sample.zip");
    await expect(page.locator(".format-entry__note")).toContainText("каждый поддерживаемый файл");
    await page.getByRole("radio", { name: "PDF · скан" }).click();
    await expect(page.getByRole("heading", { name: "Работа с PDF" })).toBeVisible();
    await expectNoWcagViolations(page, "PDF entry");
    await drop(page, ["sample.docx"]);
    await expect(page.locator(".format-entry").getByRole("alert")).toContainText("один файл PDF");
    await drop(page, ["scan.pdf"]);
    await expect(page.getByRole("list", { name: "Выбранные файлы" })).toContainText("scan.pdf");
    await page.getByRole("radio", { name: "Excel", exact: true }).click();
    await expect(page.locator(".format-entry")).toContainText("таблицы");
    await page.getByRole("button", { name: "Убрать файл" }).click();
    await expect(page.getByRole("list", { name: "Выбранные файлы" })).toHaveCount(0);
    await page.getByRole("button", { name: "К документам и тексту" }).click();
    await expect(field).toHaveValue("Сохранить черновик");
    expect(writes).toEqual([]);
});

test("общий выбор различает документы, пакеты и сканы, возврат сохраняет черновик", async ({
    page,
}) => {
    await page.route("**/api/office/features", (route) =>
        route.fulfill({
            json: {
                docx: true,
                xlsx: true,
                xlsm: true,
                rtf: true,
                basic: true,
                enhanced: false,
                strict: false,
            },
        }),
    );
    await page.route("**/api/pdf/features", (route) =>
        route.fulfill({
            json: {
                mask: true,
                convert: true,
                basic: true,
                enhanced: false,
                strict: false,
            },
        }),
    );
    await page.goto("/");
    const field = page.getByRole("textbox", { name: MASK_DATA });
    await field.fill("Черновик");
    const picker = page.locator(DATA_FILE_INPUT);
    await expect(picker).not.toHaveAttribute("multiple");
    for (const ext of ["xlsx", "xlsm", "rtf", "pdf", "zip"]) {
        await expect(picker).toHaveAttribute("accept", new RegExp("\\." + ext));
        await picker.setInputFiles(sample("sample." + ext));
        await expect(page.getByRole("list", { name: "Выбранные файлы" })).toContainText(
            "sample." + ext,
        );
        const action =
            ext === "pdf"
                ? "Начать распознавание"
                : ext === "zip"
                  ? "Начать обработку"
                  : "Начать анализ";
        await expect(page.getByRole("button", { name: action })).toBeEnabled();
        await expect(page.getByRole("button", { name: "Замаскировать" })).toHaveCount(0);
        await page.getByRole("button", { name: "К документам и тексту" }).click();
        await expect(field).toHaveValue("Черновик");
    }
    await drop(page, ["first.txt", "second.txt"]);
    await expect(page.getByRole("textbox", { name: "Ошибка" })).toHaveValue(/один файл/);
    await expect(field).toHaveValue("Черновик");
    await drop(page, ["sample.txt"]);
    await expect(field).toHaveValue("EXAMPLE");
    await expect(page.getByRole("button", { name: "Начать анализ" })).toBeEnabled();
});

test("документ и YAML загружаются вместе в любом порядке, ручное изменение сбрасывает результат", async ({
    page,
}) => {
    await page.goto("/");
    await switchMode(page, "Демаскировка");
    const data = sample("masked.txt", "[PERSON_1] и [BANK_DETAILS_1]");
    const keys = sample("keys.yml", "Физлица:\n  - VALUE-A\nБанковские реквизиты:\n  - VALUE-B");
    const picker = page.locator(DATA_FILE_INPUT);
    await expect(picker).toHaveAttribute("multiple", "");
    for (const files of [
        [keys, data],
        [data, keys],
    ]) {
        const [chooser] = await Promise.all([
            page.waitForEvent("filechooser"),
            page.getByRole("button", { name: "Выбрать документ и ключи" }).click(),
        ]);
        expect(chooser.isMultiple()).toBe(true);
        await chooser.setFiles(files);
        await expect(
            page.getByRole("list", { name: "Выбранные файлы" }).getByRole("listitem"),
        ).toHaveCount(2);
        await expect(page.getByRole("textbox", { name: DEMASK_DATA })).toHaveValue(
            "[PERSON_1] и [BANK_DETAILS_1]",
        );
        await page.getByRole("button", { name: "Демаскировать", exact: true }).click();
        await expect(page.getByRole("textbox", { name: "Результат демаскировки" })).toHaveValue(
            "VALUE-A и VALUE-B",
        );
        await page.getByRole("tab", { name: "Ключи демаскировки" }).click();
        await page.getByRole("textbox", { name: "Ключи демаскировки" }).clear();
        await expect(page.getByRole("button", { name: "Скачать файл" })).toBeDisabled();
        await expect(
            page.getByRole("list", { name: "Выбранные файлы" }).getByRole("listitem"),
        ).toHaveCount(1);
    }
});

test("форматы, зоны загрузки и кнопки помещаются на узком экране", async ({ page }) => {
    await page.goto("/");
    for (const width of [320, 390, 640, 1024, 1366]) {
        await page.setViewportSize({ width, height: 768 });
        for (const label of ["Word / Excel", "ZIP · Пакет", "PDF · скан"]) {
            await page.getByRole("radio", { name: label }).click();
            await expect(page.locator(".upload-dropzone")).toBeVisible();
            expect(
                await page.evaluate(() =>
                    Array.from(
                        document.querySelectorAll(
                            ".app-shell, .app-header, .editor-grid, .format-entry, .upload-dropzone",
                        ),
                    ).every((element) => element.scrollWidth <= element.clientWidth + 1),
                ),
            ).toBe(true);
        }
    }
});
