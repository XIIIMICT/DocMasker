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
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /Пакет/ }).click();
    const source = await readFile(process.env.E2E_OFFICE_FIXTURE!);
    const damaged = await JSZip.loadAsync(source);
    damaged.file("word/document.xml", "<invalid");
    const zip = new JSZip()
        .file("исходное-имя.docx", source)
        .file("broken.docx", await damaged.generateAsync({ type: "nodebuffer" }))
        .file("other.docx", source)
        .file(".DS_Store", Buffer.from("synthetic metadata"));
    await page.setInputFiles('input[accept=".zip,application/zip"]', {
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
    await batch.getByRole("checkbox", { name: "Выбрать исходное-имя.docx", exact: true }).check();
    await batch.getByRole("checkbox", { name: "Выбрать broken.docx", exact: true }).check();
    await batch.getByRole("button", { name: "Запустить выбранные" }).click();
    await page.reload();
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /Пакет/ }).click();
    await expect(batch).toContainText("Готов к проверке", { timeout: 45000 });
    await expect(batch.getByRole("row").filter({ hasText: "broken.docx" })).toContainText(
        "Ошибка",
        { timeout: 45000 },
    );
    await batch.getByRole("button", { name: "Открыть", exact: true }).first().click();
    const workspace = page.getByRole("region", { name: "Серверное подтверждение Office" });
    for (let i = 0; i < 30; i++) {
        if (/Осталось решений: 0 из/.test(await workspace.innerText())) break;
        await workspace.getByRole("button", { name: "Принять", exact: true }).click();
        await expect(workspace.getByRole("button", { name: "Принять", exact: true })).toBeEnabled();
    }
    await workspace.getByRole("button", { name: "Подтвердить документ", exact: true }).click();
    await expect(workspace.getByRole("status")).toContainText("Подтверждён", { timeout: 45000 });
    await workspace.getByRole("button", { name: "Назад к документам", exact: true }).click();
    const [download] = await Promise.all([
        page.waitForEvent("download"),
        batch.getByRole("button", { name: "Скачать ZIP подтверждённых" }).click(),
    ]);
    const target = info.outputPath("documents.zip");
    await download.saveAs(target);
    const result = await JSZip.loadAsync(await readFile(target));
    expect(Object.keys(result.files)).toEqual(["document-001.docx"]);
    expect(
        Object.keys(result.files).some((name) => /исходное|\.yaml|broken|other/.test(name)),
    ).toBe(false);
    const exported = await JSZip.loadAsync(
        await result.file("document-001.docx")!.async("nodebuffer"),
    );
    expect(await exported.file("word/document.xml")!.async("string")).not.toContain("Иван Петров");
    await page.screenshot({ path: info.outputPath("batch-confirmed.png"), fullPage: true });
});
