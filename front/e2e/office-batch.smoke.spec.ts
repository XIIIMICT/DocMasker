import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

test("durable DOCX batch survives reload, isolates a corrupt member and exports only one confirmed result", async ({
    page,
    context,
}, info) => {
    test.setTimeout(90000);
    test.skip(
        process.env.E2E_OFFICE_STAGES !== "true",
        "Requires isolated batch flag and synthetic fixtures",
    );
    const entered = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(entered.status()).toBe(303);
    await page.goto("/");
    const closeGuide = page.getByRole("button", { name: "Закрыть инструкцию" });
    await closeGuide.waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
    if (await closeGuide.isVisible()) await closeGuide.click();
    await page.getByRole("tab", { name: /Пакет/ }).click();
    const source = await readFile(process.env.E2E_OFFICE_FIXTURE!);
    const damaged = await JSZip.loadAsync(source);
    damaged.file("word/document.xml", "<invalid");
    const zip = new JSZip()
        .file("исходное-имя.docx", source)
        .file("broken.docx", await damaged.generateAsync({ type: "nodebuffer" }))
        .file("other.docx", source)
        .file(".DS_Store", Buffer.from("synthetic metadata"));
    await page.setInputFiles('input[accept=".zip,.docx,.xlsx,.rtf,.xlsm"]', {
        name: "synthetic-batch.zip",
        mimeType: "application/zip",
        buffer: await zip.generateAsync({ type: "nodebuffer" }),
    });
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    const batch = page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: /synthetic-batch.zip/ }) })
        .first();
    await expect(batch.getByRole("button", { name: "Открыть", exact: true })).toHaveCount(3, {
        timeout: 45000,
    });
    await expect(
        batch.getByRole("row").filter({ hasText: "other.docx" }).getByLabel("Этапы обработки"),
    ).toBeVisible();
    await batch.getByRole("checkbox", { name: "Выбрать исходное-имя.docx", exact: true }).check();
    await batch.getByRole("checkbox", { name: "Выбрать broken.docx", exact: true }).check();
    await batch.getByRole("button", { name: "Запустить выбранные" }).click();
    await page.reload();
    await closeGuide.waitFor({ state: "visible", timeout: 2500 }).catch(() => {});
    if (await closeGuide.isVisible()) await closeGuide.click();
    await page.getByRole("tab", { name: /Пакет/ }).click();
    const selectedDocument = batch.getByRole("row").filter({ hasText: "исходное-имя.docx" });
    await expect(selectedDocument).toContainText("Готов к проверке", { timeout: 45000 });
    await expect(batch.getByRole("row").filter({ hasText: "broken.docx" })).toContainText(
        "Ошибка",
        { timeout: 45000 },
    );
    await selectedDocument.getByRole("button", { name: "Открыть", exact: true }).click();
    const workspace = page.getByRole("region", { name: "Серверное подтверждение Office" });
    const remaining = workspace.getByText(/Осталось решений:/);
    const accept = workspace.getByRole("button", { name: "Принять", exact: true });
    for (let i = 0; i < 30; i++) {
        const previous = await remaining.innerText();
        if (/Осталось решений: 0 из/.test(previous)) break;
        await accept.click();
        await expect(remaining).not.toHaveText(previous);
    }
    await expect(remaining).toContainText("Осталось решений: 0 из");
    await workspace.getByRole("button", { name: "Подтвердить документ", exact: true }).click();
    await expect(workspace.getByRole("status")).toContainText("Готов к выгрузке", {
        timeout: 45000,
    });
    await workspace.getByRole("button", { name: "Назад к документам", exact: true }).click();
    await batch.getByRole("checkbox", { name: "Выбрать исходное-имя.docx", exact: true }).check();
    const [download] = await Promise.all([
        page.waitForEvent("download"),
        batch.getByRole("button", { name: "Скачать пакет с ключами" }).click(),
    ]);
    const target = info.outputPath("documents.zip");
    await download.saveAs(target);
    const result = await JSZip.loadAsync(await readFile(target));
    expect(Object.keys(result.files)).toEqual(["document-001.docx", "document-001.yaml"]);
    expect(Object.keys(result.files).some((name) => /исходное|broken|other/.test(name))).toBe(
        false,
    );
    const maskedDocument = await result.file("document-001.docx")!.async("nodebuffer");
    const exported = await JSZip.loadAsync(maskedDocument);
    expect(await exported.file("word/document.xml")!.async("string")).not.toContain("Иван Петров");
    await page.screenshot({ path: info.outputPath("batch-confirmed.png"), fullPage: true });
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
    const picker = page.locator('input[type="file"][multiple]').first();
    await picker.setInputFiles(target);
    await expect(page.getByLabel("Исходные форматы в пакете")).toContainText(
        "document-001.docx → DOCX",
    );
    await page.getByRole("button", { name: "Восстановить пакет", exact: true }).click();
    await expect(page.getByRole("button", { name: "Скачать файл", exact: true })).toBeEnabled();
    const [restored] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Скачать файл", exact: true }).click(),
    ]);
    const restoredZip = info.outputPath("originals.zip");
    await restored.saveAs(restoredZip);
    const originals = await JSZip.loadAsync(await readFile(restoredZip));
    expect(await originals.file("original-001.docx")!.async("nodebuffer")).toEqual(source);
    const recoveryProgress = page.getByRole("region", { name: "Восстановление пакета" });
    await expect(recoveryProgress).toContainText("Восстановлен");
    result.file("document-001.docx", source);
    await picker.setInputFiles({
        name: "broken-package.zip",
        mimeType: "application/zip",
        buffer: await result.generateAsync({ type: "nodebuffer" }),
    });
    await expect(page.getByText("broken-package.zip", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Восстановить пакет", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Ошибка" })).toHaveValue(/document-001/);
    await expect(page.getByLabel("Исходные форматы в пакете")).toContainText("ключ не подходит");
    await expect(page.getByRole("button", { name: "Скачать файл", exact: true })).toBeDisabled();
    const key = await result.file("document-001.yaml")!.async("string");
    const invalid = JSON.parse(key);
    invalid.ciphertext = `${invalid.ciphertext[0] === "A" ? "B" : "A"}${invalid.ciphertext.slice(1)}`;
    result.file("document-001.docx", maskedDocument);
    result.file("document-002.docx", maskedDocument);
    result.file("document-002.yaml", JSON.stringify(invalid));
    await picker.setInputFiles({
        name: "replace-key.zip",
        mimeType: "application/zip",
        buffer: await result.generateAsync({ type: "nodebuffer" }),
    });
    await expect(page.getByText("replace-key.zip", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Восстановить пакет", exact: true }).click();
    await expect(
        recoveryProgress.getByRole("listitem").filter({ hasText: "document-001.docx" }),
    ).toContainText("Восстановлен");
    await expect(
        recoveryProgress.getByRole("listitem").filter({ hasText: "document-002.docx" }),
    ).toContainText("ключ не подходит");
    await expect(page.getByRole("button", { name: "Скачать файл", exact: true })).toBeDisabled();
    await page.getByLabel("Выбрать другой ключ для document-002.docx").setInputFiles({
        name: "replacement.yaml",
        mimeType: "application/yaml",
        buffer: Buffer.from(key),
    });
    await expect(recoveryProgress).toHaveCount(0);
    await page.getByRole("button", { name: "Восстановить пакет", exact: true }).click();
    await expect(page.getByRole("button", { name: "Скачать файл", exact: true })).toBeEnabled();
    await expect(recoveryProgress.getByText("Восстановлен", { exact: true })).toHaveCount(2);
});
