import { expect, test } from "@playwright/test";

import type { Box, PdfCandidate, PdfReview } from "../src/features/pdf-ocr/model";

const jobId = "00000000-0000-4000-8000-000000000001";
const blankPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0yQAAAAASUVORK5CYII=",
    "base64",
);
const rasterHash = "a".repeat(64);

function candidate(id: string, page: number, box: Box): PdfCandidate {
    return {
        box,
        id,
        page,
        label: "person",
        label_title: "Физлица",
        text: `Синтетическая область ${id}`,
        raster_sha256: rasterHash,
        regions: [box],
        decision: "pending",
        role: "entity",
        reason: "",
        warnings: [],
        value: null,
        currency: null,
    };
}

const review: PdfReview = {
    analysis_id: "synthetic-analysis",
    source_sha256: "b".repeat(64),
    selected_types: ["person"],
    pages: [
        [candidate("control", 1, [80, 60, 140, 90])],
        [candidate("a", 2, [100, 1000, 250, 1040]), candidate("b", 2, [220, 1020, 330, 1060])],
        [candidate("c", 3, [150, 1140, 260, 1180]), candidate("d", 3, [210, 1150, 300, 1190])],
    ].map((candidates, index) => ({
        page: index + 1,
        width: 600,
        height: 1400,
        raster_sha256: rasterHash,
        ocr_status: "ready",
        candidates,
    })),
};

const profile = {
    id: "ai",
    name: "Передача в нейросеть",
    description: "Синтетический профиль",
    schema_version: 1,
    profile_version: 2,
    attribute_ids: ["person"],
    builtin: true,
};

for (const viewport of [
    { width: 1074, height: 576 },
    { width: 390, height: 844 },
]) {
    test(`PDF cycles through intersecting pairs and scrolls both outlines into view (${viewport.width}px)`, async ({
        page,
        context,
        baseURL,
    }) => {
        test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires local test entry");
        await page.setViewportSize(viewport);
        await page.route("**/api/office/features", (route) =>
            route.fulfill({
                json: { confirmation: false, original_recovery: false, batch: false },
            }),
        );
        await page.route("**/api/masking-profiles?format=pdf", (route) =>
            route.fulfill({
                json: {
                    format: "pdf",
                    registry_version: 1,
                    storage_scope: "a".repeat(64),
                    attributes: [{ id: "person", title: "Физлица", group: "personal" }],
                    groups: [{ id: "personal", title: "Персональные данные" }],
                    profiles: [profile],
                    limitations: [],
                },
            }),
        );
        await page.route("**/api/masking-profiles/snapshot", (route) =>
            route.fulfill({
                json: { ...profile, registry_version: 1, format: "pdf", profile_id: profile.id },
            }),
        );
        await page.route("**/api/review-pdf", (route) =>
            route.fulfill({
                status: 202,
                json: {
                    job_id: jobId,
                    status_url: `/api/jobs/${jobId}`,
                    result_url: `/api/jobs/${jobId}/result`,
                },
            }),
        );
        await page.route(`**/api/jobs/${jobId}`, (route) =>
            route.fulfill({
                json: {
                    status: "succeeded",
                    phase: "archive",
                    progress: 100,
                    result_url: `/api/jobs/${jobId}/result`,
                },
            }),
        );
        await page.route(`**/api/pdf-review/${jobId}`, (route) => route.fulfill({ json: review }));
        await page.route(`**/api/pdf-review/${jobId}/pages/*`, (route) =>
            route.fulfill({ contentType: "image/png", body: blankPng }),
        );

        const entry = await context.request.post("/api/auth/temporary", {
            headers: { Origin: baseURL! },
            maxRedirects: 0,
        });
        expect(entry.headers().location).toBe(new URL("/", baseURL).href);
        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await page.getByRole("tab", { name: /PDF/ }).click();
        await page.locator('input[accept=".pdf,application/pdf"]').setInputFiles({
            name: "synthetic-conflicts.pdf",
            mimeType: "application/pdf",
            buffer: Buffer.from("%PDF-1.7"),
        });
        await page.getByRole("button", { name: "Начать анализ", exact: true }).click();

        const next = page.getByRole("button", { name: "К следующему пересечению", exact: true });
        const scan = page.getByTestId("pdf-scroll");
        for (const [number, ids] of [
            [2, ["a", "b"]],
            [3, ["c", "d"]],
            [2, ["a", "b"]],
        ] as const) {
            await next.click();
            await expect(page.getByText(`Страница ${number} / 3`, { exact: true })).toBeVisible();
            await expect(scan.locator("[data-pdf-conflict]")).toHaveCount(2);
            for (const id of ids) {
                const outline = scan.locator(`#pdf-region-${id}[data-pdf-conflict] rect`);
                await expect(outline).toHaveAttribute("stroke-width", "3");
                await expect(outline).toBeInViewport({ ratio: 0.9 });
                const frame = (await outline.boundingBox())!;
                const viewport = (await scan.boundingBox())!;
                expect(frame.y).toBeGreaterThanOrEqual(viewport.y - 1);
                expect(frame.y + frame.height).toBeLessThanOrEqual(
                    viewport.y + viewport.height + 1,
                );
                await expect(page.getByTestId(`pdf-card-${id}`)).toContainText("На проверке");
            }
        }
        await expect(
            page.getByRole("button", { name: "Сформировать PDF", exact: true }),
        ).toBeDisabled();
    });
}
