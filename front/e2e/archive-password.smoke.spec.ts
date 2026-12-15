import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import { BlobReader, TextWriter, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
import JSZip from "jszip";

import type { OfficeDocument } from "../src/features/office/api";
import { openKeys } from "../src/features/protection/crypto";

for (const profile of ["basic", "enhanced", "strict"] as const) {
    test(`Office delivery offers an explicit ZIP password in the ${profile} profile`, async ({
        page,
        context,
    }) => {
        test.skip(!process.env.AUTH_APP_ORIGIN, "Requires local temporary entry");
        test.setTimeout(60_000);
        const origin = process.env.AUTH_APP_ORIGIN!;
        const docx = await readFile(new URL("./fixtures/sample.docx", import.meta.url));
        const key = "Организации:\n  - Учебная организация\n";
        const input = new JSZip();
        input.file("document.docx", docx);
        input.file("keys.yaml", key);
        const archive = await input.generateAsync({ type: "nodebuffer" });
        const row: OfficeDocument = {
            id: "11111111-1111-4111-8111-111111111111",
            kind: "docx",
            state: "confirmed",
            revision: 1,
            filename: "synthetic.docx",
            bytes: docx.length,
            selected_types: ["person"],
            expires_at: "2030-01-01T00:00:00Z",
            error_code: null,
            decisions: [],
            review: null,
            download_profile: profile,
        };

        await page.route("**/api/office/features", (route) =>
            route.fulfill({
                json: {
                    confirmation: true,
                    original_recovery: true,
                    enhanced: true,
                    strict: true,
                    synthetic_only: true,
                },
            }),
        );
        await page.route("**/api/office/documents-overview", (route) =>
            route.fulfill({ json: { documents: [row] } }),
        );
        await page.route(`**/api/office/documents/${row.id}/result`, (route) =>
            route.fulfill({ body: docx }),
        );
        await page.route(`**/api/office/documents/${row.id}/archive`, (route) => {
            expect(route.request().method()).toBe("GET");
            expect(route.request().postData()).toBeNull();
            return route.fulfill({ contentType: "application/zip", body: archive });
        });
        await page.goto("/login");
        const profileLabel = { basic: "Базовый", enhanced: "Повышенный", strict: "Строгий" }[
            profile
        ];
        await page.getByRole("radiogroup").getByText(profileLabel, { exact: true }).click();
        await page.getByRole("button", { name: "Войти", exact: true }).click();
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await expect(
            page.getByRole("button", { name: `ИБ · ${profileLabel}`, exact: true }),
        ).toBeVisible();
        if (profile === "basic") {
            await page.locator('input[accept*=".docx"]').setInputFiles({
                name: "synthetic.docx",
                mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                buffer: docx,
            });
            await page.getByRole("button", { name: "ИБ · Базовый", exact: true }).click();
            await expect(
                page.getByText(/Завершите проверку или вернитесь к загрузке/),
            ).toBeVisible();
            const option = page.getByRole("checkbox", { name: "Защитить YAML и ZIP паролем" });
            await expect(option).toBeEnabled();
            await page.getByText("Защитить YAML и ZIP паролем", { exact: true }).click();
            await expect(option).toBeChecked();
            await page.getByText("Защитить YAML и ZIP паролем", { exact: true }).click();
            await page.keyboard.press("Escape");
        }
        const documents = page.getByRole("button", { name: "Документы", exact: true });
        await documents.click();
        await expect(documents).toHaveAttribute("aria-pressed", "true");
        const downloadZip = page.getByRole("button", {
            name: "Скачать ZIP с паролем",
            exact: true,
        });
        await page.getByRole("row", { name: /synthetic.docx/ }).dblclick();
        const modal = page.getByRole("dialog", { name: "Пароль файла" });
        const passwordInput = modal.getByLabel("Пароль", { exact: true });
        const repeat = modal.getByLabel("Повторите пароль");
        const submit = modal.getByRole("button", { name: "Зашифровать и скачать" });
        const downloads: string[] = [];
        page.on("download", (download) => downloads.push(download.suggestedFilename()));

        await downloadZip.click();
        await expect(modal.getByRole("heading", { name: "Защитить ZIP паролем" })).toBeVisible();
        const emblem = modal.locator("picture img");
        await expect
            .poll(() => emblem.evaluate((img: HTMLImageElement) => img.currentSrc))
            .toMatch(/roschim-shield-motion\.webp$/);
        if (profile === "basic") await page.keyboard.press("Escape");
        else await modal.getByRole("button", { name: "Отмена" }).click();
        await expect(modal).toBeHidden();
        expect(downloads).toEqual([]);

        await downloadZip.click();
        await expect(passwordInput).toBeEmpty();
        await expect(submit).toBeDisabled();
        const manual = "Synthetic-Password-123!";
        let password = manual;
        if (profile === "basic") {
            await page.setViewportSize({ width: 390, height: 844 });
            await page.emulateMedia({ reducedMotion: "reduce" });
            await expect
                .poll(() => emblem.evaluate((img: HTMLImageElement) => img.currentSrc))
                .toMatch(/roschim-shield-still\.webp$/);
            await expect(submit).toBeInViewport();
            await modal.getByRole("button", { name: "Генератор пароля" }).click();
            await expect
                .poll(() =>
                    modal
                        .locator('[data-slot="modal-body"]')
                        .evaluate((body) => body.scrollWidth <= body.clientWidth + 1),
                )
                .toBe(true);
            await modal.getByRole("button", { name: /Длина пароля/ }).click();
            await page.getByRole("option", { name: "32 символов" }).click();
            await modal.getByText("Разрешить спецсимволы", { exact: true }).click();
            await modal.getByRole("button", { name: "Сгенерировать пароль" }).click();
            password = await passwordInput.inputValue();
            expect(password).toHaveLength(32);
            await expect(repeat).toHaveValue(password);
            await expect(passwordInput).toHaveAttribute("type", "password");
            await modal.getByRole("button", { name: "Показать пароль" }).click();
            await expect(passwordInput).toHaveAttribute("type", "text");
            await modal.getByRole("button", { name: "Скрыть пароль" }).click();
            await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
            await modal.getByRole("button", { name: "Скопировать пароль" }).click();
            await expect(modal.getByText("Пароль скопирован")).toBeVisible();
            expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(password);
            await page.evaluate(() => navigator.clipboard.writeText(""));
        } else {
            await passwordInput.fill(manual);
            await repeat.fill("different");
            await expect(submit).toBeDisabled();
            await repeat.fill(manual);
        }
        const downloadEvent = page.waitForEvent("download");
        await submit.click();
        const bytes = await readFile(await (await downloadEvent).path());
        const zip = new ZipReader(new BlobReader(new Blob([new Uint8Array(bytes)])), {
            useWebWorkers: false,
        });
        try {
            const entries = await zip.getEntries();
            expect(entries.map((entry) => entry.filename).sort()).toEqual([
                "keys.yaml",
                "masked.docx",
            ]);
            for (const entry of entries) {
                expect(entry.encrypted).toBe(true);
                expect(entry.extraFieldAES?.strength).toBe(3);
                if (entry.directory) throw new Error("Expected an archive file");
                await expect(
                    entry.getData(new TextWriter(), { password: "wrong" }),
                ).rejects.toThrow();
            }
            const maskedDocument = entries.find((entry) => entry.filename === "masked.docx");
            if (!maskedDocument || maskedDocument.directory)
                throw new Error("Missing masked document");
            const extracted = await maskedDocument.getData(new Uint8ArrayWriter(), { password });
            expect(Buffer.from(extracted).equals(docx)).toBe(true);
            const innerKey = entries.find((entry) => entry.filename === "keys.yaml");
            if (!innerKey || innerKey.directory) throw new Error("Missing recovery keys");
            const envelope = await innerKey.getData(new TextWriter(), { password });
            expect(JSON.parse(envelope).format).toBe("kashtanka-protected-yaml");
            const decrypted = await openKeys(
                new File([envelope], "keys.yaml"),
                async () => password,
            );
            expect(await decrypted.text()).toBe(key);
        } finally {
            await zip.close();
        }

        const ordinaryEvent = page.waitForEvent("download");
        await page.getByRole("button", { name: "Скачать ZIP-комплект", exact: true }).click();
        if (profile !== "basic") {
            await expect(
                modal.getByRole("heading", {
                    name:
                        profile === "enhanced"
                            ? "Защитить ключи восстановления"
                            : "Защитить ZIP паролем",
                }),
            ).toBeVisible();
            await passwordInput.fill(manual);
            await repeat.fill(manual);
            await submit.click();
        }
        const ordinary = await readFile(await (await ordinaryEvent).path());
        expect(Boolean(ordinary[6]! & 1)).toBe(profile === "strict");
        if (profile === "basic") expect(ordinary.equals(archive)).toBe(true);
        if (profile === "enhanced") {
            const files = await JSZip.loadAsync(ordinary);
            const yaml = await files.file("keys.yaml")!.async("string");
            expect(JSON.parse(yaml).format).toBe("kashtanka-protected-yaml");
        }
        if (profile === "basic") {
            await documents.click();
            await expect(documents).toHaveAttribute("aria-pressed", "false");
            await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
            await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
            await page
                .getByLabel("Документ и YAML или ZIP-комплект", { exact: true })
                .setInputFiles({
                    name: "protected.zip",
                    mimeType: "application/zip",
                    buffer: bytes,
                });
            await expect(
                modal.getByRole("heading", { name: "Открыть защищённый файл" }),
            ).toBeVisible();
            await expect(repeat).toHaveCount(0);
            await expect(passwordInput).toBeEmpty();
            await passwordInput.fill(password);
            await modal.getByRole("button", { name: "Открыть", exact: true }).click();
            await expect(modal).toBeHidden();
            await expect(
                page.getByRole("button", { name: "Восстановить данные", exact: true }),
            ).toBeEnabled();
        }
    });
}
