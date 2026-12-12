import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

test("explicit server confirmation, invalidation and exact original recovery through one picker", async ({
    page,
    context,
}, info) => {
    test.setTimeout(90000);
    test.skip(
        process.env.E2E_OFFICE_STAGES !== "true",
        "Requires isolated Office confirmation flag and synthetic fixtures",
    );
    const entered = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(entered.status()).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    const source = await readFile(process.env.E2E_OFFICE_FIXTURE!);
    const sourceHash = createHash("sha256").update(source).digest("hex");
    await page.setInputFiles('input[type=file][accept*=".docx"]', {
        name: "synthetic-stage0.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: source,
    });
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    const workspace = page.getByRole("region", { name: "Серверное подтверждение Office" });
    await expect(workspace.getByRole("status")).toContainText("Готов к проверке", {
        timeout: 45000,
    });
    await expect(
        workspace.getByRole("button", { name: "Подтвердить документ", exact: true }),
    ).toBeDisabled();
    await workspace
        .getByText("Все части документа · ручное выделение пропуска", { exact: true })
        .click();
    const parts = workspace.locator("textarea");
    const bodyIndex = await parts.evaluateAll((nodes) =>
        nodes.findIndex((node) => (node as HTMLTextAreaElement).value.includes("Учебный договор")),
    );
    expect(bodyIndex).toBeGreaterThanOrEqual(0);
    const bodyPart = parts.nth(bodyIndex);
    await bodyPart.focus();
    await bodyPart.press("Home");
    for (let i = 0; i < 7; i++) await bodyPart.press("Shift+ArrowRight");
    await expect(
        workspace.getByRole("button", { name: "Добавить маску", exact: true }),
    ).toBeVisible();
    await expect(workspace).toContainText("Осталось решений: 1 из 1");
    await workspace.getByRole("button", { name: "Добавить маску", exact: true }).click();
    await expect(workspace).toContainText("Осталось решений: 1 из 2");
    for (let count = 0; count < 30; count++) {
        if (/Осталось решений: 0 из/.test(await workspace.innerText())) break;
        await workspace.getByRole("button", { name: "Принять", exact: true }).click();
        await expect(workspace.getByRole("button", { name: "Принять", exact: true })).toBeEnabled();
    }
    await workspace.getByRole("button", { name: "Подтвердить документ", exact: true }).click();
    await expect(workspace.getByRole("status")).toContainText("Подтверждён", { timeout: 45000 });
    await page.evaluate(() => {
        (window as Window & { parentPrinted?: boolean }).parentPrinted = false;
        window.print = () => {
            (window as Window & { parentPrinted?: boolean }).parentPrinted = true;
        };
        const observer = new MutationObserver(() => {
            const frame = document.querySelector<HTMLIFrameElement>(
                'iframe[title="Печать подтверждённого документа"]',
            );
            if (!frame) return;
            frame.addEventListener("load", () => {
                if (!frame.contentWindow) return;
                frame.contentWindow.print = () => {
                    (window as Window & { printed?: string }).printed =
                        frame.contentDocument?.body.innerText;
                    frame.contentWindow?.dispatchEvent(new Event("afterprint"));
                };
            });
            observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true });
    });
    await workspace.getByRole("button", { name: "Распечатать", exact: true }).click();
    await expect
        .poll(() => page.evaluate(() => (window as Window & { printed?: string }).printed))
        .toContain("[PERSON_");
    const printState = await page.evaluate(() => ({
        text: (window as Window & { printed?: string }).printed,
        parent: (window as Window & { parentPrinted?: boolean }).parentPrinted,
    }));
    expect(printState.parent).toBe(false);
    expect(printState.text).not.toContain("Иван Петров");
    expect(printState.text).not.toContain("Учебный");
    const [keyDownload] = await Promise.all([
        page.waitForEvent("download"),
        workspace.getByRole("button", { name: "Скачать ключ", exact: true }).click(),
    ]);
    const keyPath = info.outputPath("keys.yaml");
    await keyDownload.saveAs(keyPath);
    const [maskedDownload] = await Promise.all([
        page.waitForEvent("download"),
        workspace.getByRole("button", { name: "Скачать документ", exact: true }).click(),
    ]);
    const maskedPath = info.outputPath("document.docx");
    await maskedDownload.saveAs(maskedPath);
    const masked = await JSZip.loadAsync(await readFile(maskedPath));
    expect(await masked.file("word/document.xml")!.async("string")).not.toContain("Иван Петров");
    await page.screenshot({ path: info.outputPath("confirmed-1440.png"), fullPage: true });
    await workspace.getByRole("button", { name: "Отменить решение", exact: true }).click();
    await expect(workspace.getByRole("status")).toContainText("Готов к проверке");
    await expect(
        workspace.getByRole("button", { name: "Скачать документ", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
    await page.setInputFiles('input[type=file][accept*=".docx"]', [
        {
            name: "different.docx",
            mimeType: "application/octet-stream",
            buffer: await readFile(maskedPath),
        },
        { name: "independent.yaml", mimeType: "application/yaml", buffer: await readFile(keyPath) },
    ]);
    await page.getByRole("button", { name: "Восстановить данные", exact: true }).click();
    await expect(page.getByRole("button", { name: "Скачать файл", exact: true })).toBeEnabled({
        timeout: 45000,
    });
    const [restoredDownload] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Скачать файл", exact: true }).click(),
    ]);
    const restoredPath = info.outputPath("original.docx");
    await restoredDownload.saveAs(restoredPath);
    expect(
        createHash("sha256")
            .update(await readFile(restoredPath))
            .digest("hex"),
    ).toBe(sourceHash);
});
