import { readFile } from "node:fs/promises";

import { expect, type Page } from "@playwright/test";

export async function attachMaskedPair(page: Page, extra = "") {
    await page.setInputFiles('input[type=file][accept*=".docx"]', [
        {
            name: "masked.docx",
            mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            buffer: await readFile(new URL("./fixtures/sample-masked.docx", import.meta.url)),
        },
        {
            name: "keys.yaml",
            mimeType: "application/yaml",
            buffer: Buffer.from(
                "Физлица:\n  - Иван Петров\nНомера телефонов:\n  - '+7 900 123-45-67'" + extra,
            ),
        },
    ]);
    await expect(page.getByRole("button", { name: "Восстановить данные" })).toBeEnabled();
}
