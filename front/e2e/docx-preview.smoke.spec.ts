import { readFile, writeFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";

const docxType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
async function upload(page: Page) {
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "synthetic.docx",
        mimeType: docxType,
        buffer: await readFile(new URL("./fixtures/review-attributes.docx", import.meta.url)),
    });
    await expect(page.getByRole("button", { name: "Начать анализ", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
}
test.beforeEach(async ({ context, page }) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires isolated temporary entry");
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(303);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
});

test("an obsolete Word renderer cannot overwrite a replacement document", async ({ page }) => {
    await page.addInitScript(() => {
        const state = window as typeof window & { releaseOldSource: () => void };
        const read = Blob.prototype.arrayBuffer;
        const waiting: (() => void)[] = [];
        let allowed = false;
        Blob.prototype.arrayBuffer = function () {
            if (this.type.includes("wordprocessingml") && !allowed)
                return new Promise<ArrayBuffer>((resolve, reject) => {
                    waiting.push(() => read.call(this).then(resolve, reject));
                });
            return read.call(this);
        };
        state.releaseOldSource = () => {
            allowed = true;
            waiting.splice(0).forEach((read) => read());
        };
    });
    await page.reload();
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await upload(page);
    await expect(page.locator(".review-card--pending").first()).toBeVisible();
    await page.getByRole("button", { name: "Выбрать другой файл", exact: true }).click();
    const zip = await JSZip.loadAsync(
        await readFile(new URL("./fixtures/review-attributes.docx", import.meta.url)),
    );
    const xml = await zip.file("word/document.xml")!.async("string");
    zip.file("word/document.xml", xml.replace(/(<w:t[^>]*>)/, "$1zz_SYNTHETIC_NEW_SOURCE_zz "));
    await page.setInputFiles('input[type="file"][accept*=".docx"]', {
        name: "new-synthetic.docx",
        mimeType: "application/octet-stream",
        buffer: await zip.generateAsync({ type: "nodebuffer" }),
    });
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    const source = page.locator(".docx-viewer__surface");
    await expect(source).toContainText("zz_SYNTHETIC_NEW_SOURCE_zz");
    await expect(page.getByRole("button", { name: "Принять", exact: true }).first()).toBeEnabled();
    await page.evaluate(() =>
        (window as typeof window & { releaseOldSource: () => void }).releaseOldSource(),
    );
    await page.waitForTimeout(500);
    await expect(source).toContainText("zz_SYNTHETIC_NEW_SOURCE_zz");
});

test("Word review does not wait for final DOCX/YAML construction; first acceptance works", async ({
    page,
}, info) => {
    test.setTimeout(60000);
    let applyCount = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route("**/api/apply-review", async (route) => {
        applyCount++;
        await gate;
        await route.continue().catch(() => {});
    });
    try {
        const started = Date.now();
        await upload(page);
        await expect(page.locator(".review-card--pending").first()).toBeVisible();
        const accept = page.getByRole("button", { name: "Принять", exact: true }).first();
        await expect(accept).toBeEnabled({ timeout: 5000 });
        expect(applyCount).toBe(0);
        await writeFile(
            info.outputPath("review-ready.json"),
            JSON.stringify({
                total_to_review_ms: Date.now() - started,
                eager_apply_requests: applyCount,
            }),
        );
        await page.screenshot({ path: info.outputPath("source-review-ready.png"), fullPage: true });
        await accept.click();
        await expect(page.getByRole("button", { name: /Принятые предложения/ })).toContainText("1");
        expect(applyCount).toBe(0);
        await page
            .getByRole("button", { name: "Принять оставшиеся предложения", exact: true })
            .click();
        await expect.poll(() => applyCount).toBe(1);
        const download = page.getByRole("button", { name: /^Только DOCX/ });
        await expect(download).toBeDisabled();
        release();
        await expect(download).toBeEnabled({ timeout: 30000 });
        const downloaded = page.waitForEvent("download");
        await download.click();
        expect(await (await downloaded).failure()).toBeNull();
    } finally {
        release();
    }
});

test("Word key preview is prepared on demand without accepting pending proposals", async ({
    page,
}) => {
    let applies = 0;
    page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/apply-review") applies++;
    });
    await upload(page);
    await expect(page.getByRole("button", { name: "Принять", exact: true }).first()).toBeEnabled();
    expect(applies).toBe(0);
    await page.getByRole("tab", { name: "Ключи демаскировки", exact: true }).click();
    await expect(page.locator('pre[aria-label="Ключи демаскировки YAML"]')).not.toBeEmpty();
    expect(applies).toBe(1);
    await expect(page.getByRole("button", { name: "Скачать YAML", exact: true })).toBeDisabled();
    await page.getByRole("tab", { name: "Оригинал с пометками", exact: true }).click();
    await expect(page.getByRole("button", { name: "Принять", exact: true }).first()).toBeEnabled();
    expect(await page.locator(".review-card--pending").count()).toBeGreaterThan(1);
});

test("a failed optional Word result does not trap source review or require uploading again", async ({
    page,
}) => {
    let applies = 0;
    await page.route("**/api/apply-review", (route) => {
        applies++;
        return applies === 1
            ? route.fulfill({ status: 503, json: { detail: "Синтетическая временная ошибка" } })
            : route.continue();
    });
    await upload(page);
    await expect(page.getByRole("button", { name: "Принять", exact: true }).first()).toBeEnabled();
    await page.getByRole("tab", { name: "Ключи демаскировки", exact: true }).click();
    await expect(
        page.getByRole("alert").filter({ hasText: "Синтетическая временная ошибка" }),
    ).toBeVisible();
    expect(applies).toBe(1);
    await page.getByRole("tab", { name: "Оригинал с пометками", exact: true }).click();
    await expect(page.getByRole("button", { name: "Принять", exact: true }).first()).toBeEnabled();
    expect(applies).toBe(1);
    await page.getByRole("tab", { name: "Ключи демаскировки", exact: true }).click();
    await expect(page.locator('pre[aria-label="Ключи демаскировки YAML"]')).not.toBeEmpty();
    expect(applies).toBe(2);
});

test("Word render failure disables acceptance without an endless preparing indicator", async ({
    page,
}) => {
    await page.evaluate(() => {
        const read = Blob.prototype.arrayBuffer;
        Blob.prototype.arrayBuffer = function () {
            return this.type.includes("wordprocessingml")
                ? Promise.reject(new Error("synthetic render failure"))
                : read.call(this);
        };
    });
    await upload(page);
    await expect(page.locator(".review-card--pending").first()).toBeVisible();
    await expect(
        page.getByText("Не удалось отобразить предпросмотр документа.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Принять", exact: true }).first()).toBeDisabled();
    await expect(
        page.getByRole("progressbar", { name: "Готовим предпросмотр…", exact: true }),
    ).toHaveCount(0);
});

test("Word acceptance waits for the actual source rendering, then accepts on the first click", async ({
    page,
}) => {
    await page.addInitScript(() => {
        const state = window as typeof window & {
            releaseSource: () => void;
            sourceReaders: (() => void)[];
            sourceAllowed: boolean;
        };
        const read = FileReader.prototype.readAsArrayBuffer;
        const arrayBuffer = Blob.prototype.arrayBuffer;
        state.sourceAllowed = false;
        state.sourceReaders = [];
        Blob.prototype.arrayBuffer = function () {
            if (this.type.includes("wordprocessingml") && !state.sourceAllowed)
                return new Promise<ArrayBuffer>((resolve, reject) => {
                    state.sourceReaders.push(() => arrayBuffer.call(this).then(resolve, reject));
                });
            return arrayBuffer.call(this);
        };
        FileReader.prototype.readAsArrayBuffer = function (blob: Blob) {
            if (blob.type.includes("wordprocessingml") && !state.sourceAllowed)
                state.sourceReaders.push(() => read.call(this, blob));
            else read.call(this, blob);
        };
        state.releaseSource = () => {
            state.sourceAllowed = true;
            state.sourceReaders.splice(0).forEach((read) => read());
        };
    });
    // Install the controlled FileReader before the application mounts.
    await page.reload();
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await upload(page);
    await expect(page.locator(".review-card--pending").first()).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(
                () =>
                    (window as typeof window & { sourceReaders: (() => void)[] }).sourceReaders
                        .length,
            ),
        )
        .toBeGreaterThan(0);
    const accept = page.getByRole("button", { name: "Принять", exact: true }).first();
    await expect(accept).toBeDisabled();
    await expect(page.getByText("Готовим предпросмотр…", { exact: true }).first()).toBeVisible();
    await page.evaluate(() =>
        (window as typeof window & { releaseSource: () => void }).releaseSource(),
    );
    await expect(accept).toBeEnabled();
    await accept.click();
    await expect(page.getByRole("button", { name: /Принятые предложения/ })).toContainText("1");
});
