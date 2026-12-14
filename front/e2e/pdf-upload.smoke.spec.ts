import { createHash } from "node:crypto";

import { expect, test } from "@playwright/test";

/** Valid small page with an inert comment: exercise bytes, not OCR resource limits. */
function syntheticPdf(bytes: number): Buffer {
    const stream = "BT /F1 20 Tf 40 100 Td (Invoice 1250 RUB) Tj ET";
    const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ];
    let text = "%PDF-1.4\n";
    const offsets = [0];
    for (const [index, object] of objects.entries()) {
        offsets.push(text.length);
        text += `${index + 1} 0 obj\n${object}\nendobj\n`;
    }
    const xref = text.length;
    text += `xref\n0 6\n0000000000 65535 f \n${offsets
        .slice(1)
        .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
        .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n`;
    const end = "\n%%EOF\n";
    return Buffer.concat([
        Buffer.from(text + "%"),
        Buffer.alloc(bytes - text.length - 1 - end.length, 32),
        Buffer.from(end),
    ]);
}

test("PDF uploads survive ingress and auth proxy through 25 MiB, larger files retain the backend limit", async ({
    page,
    context,
}, info) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires an isolated temporary entry");
    test.setTimeout(240000);
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.getByRole("button", { name: "Распознать скан в Word или Excel" }).click();
    await page.getByRole("tab", { name: "Excel + YAML", exact: true }).click();
    const medium = syntheticPdf(12 * 1024 * 1024);
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "synthetic-upload.pdf",
        mimeType: "application/pdf",
        buffer: medium,
    });
    const metadata = page.waitForResponse(
        (response) =>
            response.ok() && /^\/api\/pdf-to-docx\/[^/]+$/.test(new URL(response.url()).pathname),
        { timeout: 120000 },
    );
    const submitted = page.waitForResponse(
        (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === "/api/pdf-to-docx",
    );
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    expect((await submitted).status()).toBe(202);
    const review = await (await metadata).json();
    expect(review.source_sha256).toBe(createHash("sha256").update(medium).digest("hex"));
    expect(review.pages).toHaveLength(1);
    await expect(page.getByRole("checkbox")).toBeEnabled();
    await page.screenshot({ path: info.outputPath("12-mib-ready.png"), fullPage: true });

    const boundary = syntheticPdf(25 * 1024 * 1024);
    const response = await context.request.post("/api/pdf-to-docx", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        multipart: {
            file: { name: "boundary.pdf", mimeType: "application/pdf", buffer: boundary },
        },
        timeout: 90000,
    });
    expect(response.status()).toBe(202);
    const job = await response.json();
    await expect
        .poll(
            async () => {
                const status = await (await context.request.get(job.status_url)).json();
                return status.status;
            },
            { timeout: 90000, intervals: [1000, 2000] },
        )
        .toBe("succeeded");
    const boundaryReview = await (
        await context.request.get(`/api/pdf-to-docx/${job.job_id}`)
    ).json();
    expect(boundaryReview.source_sha256).toBe(createHash("sha256").update(boundary).digest("hex"));
    const rejected = await context.request.post("/api/pdf-to-docx", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        multipart: {
            file: {
                name: "too-large.pdf",
                mimeType: "application/pdf",
                buffer: syntheticPdf(25 * 1024 * 1024 + 1),
            },
        },
        timeout: 90000,
    });
    expect(rejected.status()).toBe(413);
    expect((await rejected.json()).code).toBe("pdf_upload_limit");
});
