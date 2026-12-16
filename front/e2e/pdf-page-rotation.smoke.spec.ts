import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import type { PdfReview } from "../src/features/pdf-ocr/model";

const fixture = process.env.PDF_ROTATION_ACCEPTANCE_FILE;

for (const [profile, label] of [
    ["basic", "Базовый"],
    ["enhanced", "Повышенный"],
    ["strict", "Строгий"],
] as const) {
    test(`queue rotates one PDF page and keeps the other page checked (${profile})`, async ({
        baseURL,
        context,
        page,
    }) => {
        test.skip(!fixture, "Requires a synthetic two-page PDF and isolated profile stand");
        test.setTimeout(150_000);
        page.setDefaultTimeout(15_000);
        const headers = { Origin: baseURL! };
        expect(
            (
                await context.request.post("/api/auth/temporary", {
                    headers,
                    maxRedirects: 0,
                })
            ).status(),
        ).toBe(303);
        const queued = await context.request.post("/api/review-pdf", {
            headers,
            multipart: {
                file: {
                    name: "rotation.pdf",
                    mimeType: "application/pdf",
                    buffer: await readFile(fixture!),
                },
                processing_profile: profile,
                operator_queue: "true",
            },
        });
        expect(queued.status()).toBe(202);
        const original = await queued.json();
        await expect
            .poll(
                async () => (await (await context.request.get(original.status_url)).json()).status,
                {
                    timeout: 75_000,
                },
            )
            .toBe("succeeded");
        const metadata: PdfReview = await (
            await context.request.get(`/api/pdf-review/${original.job_id}`)
        ).json();
        expect(metadata.pages).toHaveLength(2);

        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        async function confirmProfile() {
            await page
                .getByRole("radiogroup", { name: "Профиль информационной безопасности" })
                .getByText(label, { exact: true })
                .click();
            await page.getByRole("button", { name: "Подтвердить профиль" }).click();
        }
        await confirmProfile();
        await page.getByRole("button", { name: "Документы", exact: true }).click();
        await page.getByRole("button", { name: "Очередь обработки", exact: true }).click();
        await page.getByRole("button", { name: "Открыть рецензию", exact: true }).click();
        const reviewed = page.getByRole("checkbox", { name: "Ручная проверка страницы завершена" });
        const manualFirst =
            metadata.pages[0].ocr_status !== "ready" || metadata.pages[0].manual_review_required;
        if (manualFirst) {
            await expect(reviewed).toBeEnabled();
            await reviewed.press("Space");
        } else {
            await page
                .getByRole("button", { name: "Принять все предложения", exact: true })
                .click();
            await page.getByRole("button", { name: "Следующая", exact: true }).click();
        }
        await expect(page.getByText("Страница 2 / 2", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Повернуть страницу", exact: true }).click();
        await page.getByRole("menuitem", { name: "90° вправо", exact: true }).click();
        await expect(page.getByRole("dialog", { name: "Повернуть страницу 2?" })).toContainText(
            "Решения по остальным страницам сохранятся",
        );
        const rotation = page.waitForResponse((response) =>
            response.url().endsWith(`/api/pdf-review/${original.job_id}/rotate`),
        );
        await page.getByRole("button", { name: "Повернуть и распознать" }).click();
        const receipt = await rotation;
        expect(receipt.status()).toBe(202);
        const next = await receipt.json();
        const image = page.getByRole("img", { name: "Скан страницы 2", exact: true });
        await expect(image).toHaveAttribute("src", `/api/pdf-review/${next.job_id}/pages/2`, {
            timeout: 75_000,
        });
        const rotated: PdfReview = await (
            await context.request.get(`/api/pdf-review/${next.job_id}`)
        ).json();
        expect(rotated.analysis_id).not.toBe(metadata.analysis_id);
        expect(rotated.pages[0]).toEqual(metadata.pages[0]);
        expect(rotated.pages[1].width).toBe(metadata.pages[1].height);
        expect(rotated.pages[1].height).toBe(metadata.pages[1].width);
        await expect(reviewed).not.toBeChecked();
        await expect(page.getByRole("button", { name: "Сформировать PDF" })).toBeDisabled();
        await page.getByRole("button", { name: "Предыдущая", exact: true }).click();
        if (manualFirst) await expect(reviewed).toBeChecked();
        else if (rotated.pages[1].candidates.length)
            await expect(page.locator("#pdf-export-status")).toHaveText(
                `Осталось предложений: ${rotated.pages[1].candidates.length}`,
            );
        await page.reload();
        await page.waitForLoadState("networkidle");
        const intro = page.getByRole("button", { name: "Закрыть инструкцию" });
        if (await intro.isVisible()) await intro.click();
        await confirmProfile();
        await page.getByRole("button", { name: "Документы", exact: true }).click();
        await page.getByRole("button", { name: "Очередь обработки", exact: true }).click();
        await page.getByRole("button", { name: "Открыть рецензию", exact: true }).click();
        await page.getByRole("button", { name: "Следующая", exact: true }).click();
        await expect(image).toHaveAttribute("src", `/api/pdf-review/${next.job_id}/pages/2`);
    });
}
