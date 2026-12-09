import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

const origin = process.env.AUTH_APP_ORIGIN!;

test("isolated sessions cannot access another operator's job or recovery keys; logout revokes access", async ({
    browser,
}) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires isolated synthetic entry");
    const a = await browser.newContext(),
        b = await browser.newContext();
    try {
        for (const context of [a, b]) {
            expect(
                (
                    await context.request.post(`${origin}/api/auth/temporary`, {
                        headers: { Origin: origin },
                        maxRedirects: 0,
                    })
                ).status(),
            ).toBe(303);
        }
        const submitted = await a.request.post(`${origin}/api/jobs/submit`, {
            multipart: {
                kind: "mask_text",
                text: "Синтетический контакт: audit-fixture@example.test",
            },
            headers: { Origin: origin },
        });
        expect(submitted.status()).toBe(202);
        const job = await submitted.json();
        await expect
            .poll(
                async () =>
                    (await (await a.request.get(new URL(job.status_url, origin).href)).json())
                        .status,
                { timeout: 30000 },
            )
            .toBe("succeeded");
        const download = await a.request.get(new URL(job.result_url, origin).href);
        expect(download.status()).toBe(200);
        expect(download.headers()["cache-control"]).toBe("no-store");
        const zip = await JSZip.loadAsync(await download.body());
        const result = JSON.parse(await zip.file("result.json")!.async("string"));
        expect(result.keys).toContain("audit-fixture@example.test");
        expect(result.text).not.toContain("audit-fixture@example.test");
        for (const path of [job.status_url, job.result_url])
            expect((await b.request.get(new URL(path, origin).href)).status()).toBe(404);
        const previous = await a.storageState();
        expect(
            (
                await a.request.post(`${origin}/api/auth/logout`, {
                    headers: { Origin: origin },
                    maxRedirects: 0,
                })
            ).status(),
        ).toBe(303);
        const revoked = await browser.newContext({ storageState: previous });
        try {
            expect((await revoked.request.get(new URL(job.result_url, origin).href)).status()).toBe(
                401,
            );
        } finally {
            await revoked.close();
        }
    } finally {
        await a.close();
        await b.close();
    }
});

test("Word preview sanitization in Chromium preserves text and styles without active or remote elements", async ({
    page,
}) => {
    const bundle = execFileSync(
        "bun",
        ["build", "./e2e/helpers/docx-safety-browser.ts", "--target=browser", "--format=iife"],
        { cwd: process.cwd(), encoding: "utf8" },
    );
    await page.route("https://example.test/**", (route) => route.abort());
    await page.goto("about:blank");
    await page.addScriptTag({ content: bundle });
    const state = await page.evaluate(() => {
        const element = document.createElement("div");
        // Detached, harmless markup: no scripts or network requests are executed.
        element.innerHTML =
            '<article><p style="font-weight:bold">📎 Синтетический текст ё</p><iframe srcdoc="&lt;p&gt;Harmless&lt;/p&gt;"></iframe><a href="javascript:void(0)">Ссылка</a><img src="https://example.test/never-requested"><a href="https://example.test">Сайт</a></article>';
        (window as any).PreviewSafety.sanitizeDocxPreview(element);
        return {
            text: element.querySelector("p")?.textContent,
            bold: element.querySelector("p")?.style.fontWeight,
            frames: element.querySelectorAll("iframe,script,object,embed").length,
            remote: element.querySelector("img")?.getAttribute("src"),
            href: element.querySelector("a")?.getAttribute("href"),
            rel: element.querySelectorAll("a")[1]?.getAttribute("rel"),
        };
    });
    expect(state).toEqual({
        text: "📎 Синтетический текст ё",
        bold: "bold",
        frames: 0,
        remote: null,
        href: null,
        rel: "noopener noreferrer",
    });
});

test("synthetic PDF uses credential-minimal native processing and downloads a raster-only masked PDF", async ({
    page,
    context,
}, info) => {
    test.setTimeout(180000);
    test.skip(
        !process.env.SECURITY_SYNTHETIC_PDF || process.env.AUTH_ACCESS_MODE !== "temporary",
        "Requires generated local synthetic PDF",
    );
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: origin },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(303);
    let review: any, jobId: string;
    page.on("response", async (response) => {
        const path = new URL(response.url()).pathname;
        if (/^\/api\/pdf-review\/[^/]+$/.test(path) && response.ok()) {
            review = await response.json();
            jobId = path.split("/").at(-1)!;
        }
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "synthetic-security.pdf",
        mimeType: "application/pdf",
        buffer: await readFile(process.env.SECURITY_SYNTHETIC_PDF!),
    });
    await page.getByRole("button", { name: /^Публичное размещение/ }).click();
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    await expect.poll(() => review?.pages?.length, { timeout: 120000 }).toBe(1);
    const candidates = review.pages[0].candidates;
    expect(candidates.some((c: any) => c.label === "amount")).toBe(true);
    expect(candidates.some((c: any) => c.label === "email")).toBe(true);
    for (const candidate of candidates)
        await page
            .getByTestId(`pdf-card-${candidate.id}`)
            .getByRole("button", { name: "Принять", exact: true })
            .click();
    await page.getByRole("button", { name: "Сформировать PDF", exact: true }).click();
    const button = page.getByRole("button", { name: "Скачать PDF", exact: true });
    await expect(button).toBeEnabled({ timeout: 30000 });
    const event = page.waitForEvent("download");
    await button.click();
    await (await event).saveAs(info.outputPath("masked.pdf"));
    await writeFile(info.outputPath("review.json"), JSON.stringify(review));
    const raster = await context.request.get(`/api/pdf-review/${jobId!}/pages/1`);
    expect(raster.status()).toBe(200);
    await writeFile(info.outputPath("source.png"), await raster.body());
    await page.screenshot({ path: info.outputPath("pdf-result.png"), fullPage: true });
});

test("legacy text masking and YAML restoration use the authenticated BFF", async ({
    page,
    context,
}) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires isolated entry");
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: origin },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    const source = "Синтетический контакт audit-fixture@example.test";
    await page.getByRole("textbox", { name: "Данные для маскировки" }).fill(source);
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/mask");
    await page.getByRole("button", { name: "Замаскировать", exact: true }).click();
    const masked = await response;
    expect(masked.status()).toBe(200);
    expect(masked.headers()["cache-control"]).toBe("no-store");
    const payload = await masked.json();
    expect(payload.text).not.toContain("audit-fixture@example.test");
    await expect(page.getByRole("textbox", { name: "Результат", exact: true })).toHaveValue(
        payload.text,
    );
    const restored = await page.evaluate(async (data) => {
        const r = await fetch("/api/unmask", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: data.text, keys: data.keys }),
        });
        return { status: r.status, text: (await r.json()).text };
    }, payload);
    expect(restored).toEqual({ status: 200, text: source });
});
