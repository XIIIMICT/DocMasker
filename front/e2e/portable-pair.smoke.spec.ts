import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

const profileLabels = { basic: "Базовый", enhanced: "Повышенный", strict: "Строгий" };
const officePicker = 'input[type=file][accept*=".docx"]';

for (const [profile, ext, variant] of [
    ["basic", "rtf", "png"],
    ["enhanced", "rtf", "png"],
    ["strict", "rtf", "png"],
    ["basic", "rtf", "jpeg"],
    ["enhanced", "rtf", "jpeg"],
    ["strict", "rtf", "jpeg"],
    ["strict", "rtf", "horizontal"],
    ["strict", "rtf", "vertical"],
    ["strict", "rtf", "nested"],
    ["basic", "rtf"],
    ["enhanced", "rtf"],
    ["strict", "rtf"],
    ["basic", "docx"],
    ["enhanced", "docx"],
    ["strict", "docx"],
    ["basic", "xlsx"],
    ["enhanced", "xlsx"],
    ["strict", "xlsx"],
] as const) {
    test(`portable ${ext} ${variant ?? "synthetic"} downloads and new-session recovery: ${profile}`, async ({
        browser,
    }) => {
        const fixtures = process.env.E2E_OFFICE_FORMAT_FIXTURES;
        const baseURL = process.env.AUTH_APP_ORIGIN;
        test.skip(
            !fixtures || !baseURL || process.env.E2E_PORTABLE_PAIR !== "true",
            "Requires local Office stack and single-use runner supervisor",
        );
        test.setTimeout(150000);
        // Only use the supported synthetic Office corpus, never user documents.
        const source = await readFile(`${fixtures}/${variant ?? "synthetic"}.${ext}`);
        const password = crypto.randomUUID();
        async function enter() {
            const context = await browser.newContext({ baseURL });
            const page = await context.newPage();
            page.setDefaultTimeout(20000);
            const button = (name: string) => page.getByRole("button", { name, exact: true });
            const closeGuide = button("Закрыть инструкцию");
            await page.addLocatorHandler(closeGuide, () => closeGuide.click());
            await page.goto("/login");
            await page
                .getByRole("radiogroup", { name: "Профиль информационной безопасности" })
                .getByText(profileLabels[profile], { exact: true })
                .click();
            await button("Войти").click();
            await page.waitForURL(new URL("/", baseURL!).href);
            await expect(button(`ИБ · ${profileLabels[profile]}`)).toBeVisible();
            await expect(page.getByRole("tab", { name: /^Word \/ Excel / })).toBeVisible();
            await expect(button("Выбрать файл")).toBeVisible();
            async function unlock(opening: boolean) {
                const modal = page.getByRole("dialog", { name: "Пароль файла" });
                await modal.getByLabel("Пароль", { exact: true }).fill(password);
                if (!opening) await modal.getByLabel("Повторите пароль").fill(password);
                await button(opening ? "Открыть" : "Зашифровать и скачать").click();
            }
            async function download(name: string, protect = false) {
                const event = page.waitForEvent("download");
                await button(name).click();
                if (protect) await unlock(false);
                return readFile(await (await event).path());
            }
            async function openRecovery() {
                await page.getByRole("button", { name: /^Режим:/ }).click();
                await page
                    .getByRole("menuitemradio", { name: "Демаскировка", exact: true })
                    .click();
                await expect(page.getByRole("tab", { name: "Word / Excel / PDF" })).toBeVisible();
                await expect(button("Документ и YAML или ZIP-комплект")).toBeVisible();
            }
            return { page, context, button, unlock, download, openRecovery };
        }
        const sender = await enter();
        await sender.page.setInputFiles(officePicker, {
            name: `synthetic.${ext}`,
            mimeType: ext === "rtf" ? "application/rtf" : "application/octet-stream",
            buffer: source,
        });
        const admission = sender.page.waitForResponse(
            (response) =>
                new URL(response.url()).pathname === "/api/office/documents" &&
                response.request().method() === "POST",
        );
        await sender.button("Начать анализ").click();
        const admitted = await admission;
        expect(admitted.ok()).toBe(true);
        const document = await admitted.json();
        expect(document.processing_policy?.profile).toBe(profile);
        const work = sender.page.getByRole("region", { name: "Серверное подтверждение Office" });
        await expect(work.locator("header").getByRole("status")).toContainText("Готов к проверке", {
            timeout: 45000,
        });
        const preview = work.getByLabel("Исходный документ", { exact: true });
        await expect(
            ext === "xlsx"
                ? preview.locator(".xlsx-review__silurus-viewer")
                : preview.locator(".docx-wrapper"),
        ).toBeVisible();
        await work.getByRole("button", { name: /^Принять (всё|во всей книге) \(\d+\)$/ }).click();
        await sender.button("Подтвердить документ").click();
        await expect(sender.page.getByRole("heading", { name: "Готовые документы" })).toBeVisible({
            timeout: 45000,
        });
        const yaml = await sender.download("Скачать YAML", profile !== "basic");
        const doc = await sender.download("Скачать документ");
        if (variant) {
            const output = await JSZip.loadAsync(doc);
            const xml = await output.file("word/document.xml")!.async("string");
            expect(xml).not.toContain("probe@example.org");
            if (variant === "png" || variant === "jpeg") {
                expect(xml).toContain("[RTF_IMAGE_1]");
                expect(output.file(/^word\/media\//)).toHaveLength(0);
            } else {
                expect(xml).toContain("<w:tbl>");
                expect(xml).toContain(
                    variant === "horizontal"
                        ? "w:gridSpan"
                        : variant === "vertical"
                          ? "w:vMerge"
                          : "Nested",
                );
            }
        }
        const zip = await sender.download("Скачать ZIP-комплект", profile !== "basic");
        expect(Boolean(zip[6]! & 1)).toBe(profile === "strict");
        if (profile === "basic") expect(JSON.parse(yaml.toString()).header.version).toBe(2);
        else expect(JSON.parse(yaml.toString()).format).toBe("kashtanka-protected-yaml");
        await sender.openRecovery();
        await sender.context.close();
        for (const files of [
            [
                { name: ext === "xlsx" ? "masked.xlsx" : "masked.docx", buffer: doc },
                { name: "independent.yaml", buffer: yaml },
            ],
            [{ name: "pair.zip", buffer: zip }],
        ]) {
            const receiver = await enter();
            await receiver.openRecovery();
            await receiver.page.setInputFiles(
                officePicker,
                files.map((file) => ({ ...file, mimeType: "application/octet-stream" })),
            );
            if (profile !== "basic") await receiver.unlock(true);
            await expect(
                ext === "xlsx"
                    ? receiver.page
                          .getByLabel("Замаскированная книга Excel")
                          .locator("canvas")
                          .first()
                    : receiver.page.locator(".docx-wrapper").first(),
            ).toBeVisible();
            const restore = receiver.page.waitForResponse("**/api/office/restore-original");
            await receiver.button("Восстановить данные").click();
            expect((await restore).status()).toBe(202);
            await expect(receiver.button("Скачать файл")).toBeEnabled({ timeout: 45000 });
            if (ext !== "rtf") {
                await expect(
                    ext === "xlsx"
                        ? receiver.page
                              .getByLabel("Восстановленная книга Excel")
                              .locator("canvas")
                              .first()
                        : receiver.page.locator(".editor-pane").last().locator(".docx-wrapper"),
                ).toBeVisible();
            }
            expect((await receiver.download("Скачать файл")).equals(source)).toBe(true);
            await receiver.context.close();
        }
    });
}

for (const kind of ["txt", "pdf"] as const) {
    test("strict single-use " + kind + " password downloads", async ({ page, context }) => {
        const baseURL = process.env.AUTH_APP_ORIGIN;
        const fixture = process.env.PDF_OCR_ACCEPTANCE_FILE;
        test.skip(
            !baseURL || process.env.E2E_PORTABLE_PAIR !== "true" || (kind === "pdf" && !fixture),
            "Requires single-use supervisor and synthetic fixtures",
        );
        test.setTimeout(180000);
        page.setDefaultTimeout(20000);
        await context.request.post("/api/auth/temporary", {
            headers: { Origin: baseURL! },
            maxRedirects: 0,
        });
        await page.goto("/");
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        await button("Закрыть инструкцию").click();
        const profileChoice = page.getByRole("radiogroup", {
            name: "Профиль информационной безопасности",
        });
        await profileChoice.getByText("Строгий", { exact: true }).click();
        await button("Подтвердить профиль").click();
        const password = crypto.randomUUID();
        const picker = page.getByLabel("Загрузить документ для маскировки");
        async function download(name: string) {
            const event = page.waitForEvent("download");
            await button(name).click();
            const modal = page.getByRole("dialog", { name: "Пароль файла" });
            await modal.getByLabel("Пароль", { exact: true }).fill(password);
            await modal.getByLabel("Повторите пароль").fill(password);
            await button("Зашифровать и скачать").click();
            return readFile(await (await event).path());
        }
        if (kind === "txt") {
            await picker.setInputFiles({
                name: "sample.txt",
                mimeType: "text/plain",
                buffer: Buffer.from("Адрес probe@example.org"),
            });
            await button("Начать анализ").click();
            await page.getByRole("button", { name: /^Принять всё/ }).click();
            await button("Подтвердить документ").click();
            await expect(page.getByRole("textbox", { name: "Результат", exact: true })).toHaveValue(
                /Адрес \[/,
                {
                    timeout: 30000,
                },
            );
        } else {
            await picker.setInputFiles(fixture!);
            await button("Снять выбор").click();
            await page.getByRole("checkbox", { name: "Суммы", exact: true }).press("Space");
            const review = page.waitForResponse(
                (r) => /\/api\/pdf-review\/[^/]+$/.test(r.url()) && r.ok(),
                { timeout: 110000 },
            );
            const sent = page.waitForResponse((r) => r.url().endsWith("/api/review-pdf"));
            await button("Начать анализ").click();
            expect((await sent).status()).toBe(202);
            const response = await review;
            const data = (await response.json()) as { pages: { candidates: { id: string }[] }[] };
            expect(data.pages.length).toBeGreaterThan(0);
            const candidates = data.pages.flatMap((p) => p.candidates);
            expect(candidates.length).toBeGreaterThanOrEqual(2);
            for (const [i, c] of candidates.entries())
                await page
                    .getByTestId(`pdf-card-${c.id}`)
                    .getByRole("button", { name: i === 0 ? "Принять" : "Отклонить", exact: true })
                    .click();
            await button("Способ сохранения PDF").click();
            await page
                .getByRole("menuitemradio", { name: "PDF с ключами восстановления", exact: true })
                .click();
            const apply = page.waitForRequest((r) => r.url().endsWith("/api/apply-pdf-review"));
            await button("Сформировать PDF").click();
            expect((await apply).postDataJSON().strict).toBe(true);
            await expect(button("Скачать YAML")).toBeVisible({ timeout: 30000 });
        }
        const yaml = await download(
            kind === "txt" ? "Скачать ключи восстановления (.yaml)" : "Скачать YAML",
        );
        expect(JSON.parse(yaml.toString()).format).toBe("kashtanka-protected-yaml");
        const zip = await download(
            kind === "txt" ? "Скачать ZIP с паролем" : "Скачать ZIP-комплект",
        );
        expect(Boolean(zip[6]! & 1)).toBe(true);
        {
            await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
            await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
            await page
                .getByLabel("Документ и YAML или ZIP-комплект", { exact: true })
                .setInputFiles({
                    name: "archive.zip",
                    mimeType: "application/zip",
                    buffer: zip,
                });
            await page
                .getByRole("dialog", { name: "Пароль файла" })
                .getByLabel("Пароль", { exact: true })
                .fill(password);
            await button("Открыть").click();
            if (kind === "txt") {
                await button("Восстановить данные").click();
                const restored = page.waitForEvent("download");
                await button("Скачать файл").click();
                expect((await readFile(await (await restored).path())).toString()).toBe(
                    "Адрес probe@example.org",
                );
                return;
            }
            await button("Восстановить PDF").click();
            const link = page.getByRole("link", { name: "Скачать восстановленный PDF" });
            await expect(link).toBeVisible({ timeout: 30000 });
            const event = page.waitForEvent("download");
            await link.click();
            expect((await readFile(await (await event).path())).subarray(0, 5).toString()).toBe(
                "%PDF-",
            );
        }
    });
}
