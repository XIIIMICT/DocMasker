import { expect, test } from "@playwright/test";

const REVIEW = "11111111-1111-4111-8111-111111111111";
const OUTPUT = "22222222-2222-4222-8222-222222222222";

test("PDF review saves decisions, restores the draft and exports only checked pages", async ({
    page,
}) => {
    let revision = 0;
    let draft: Record<string, unknown> | null = null;
    let holdSave = false;
    const releaseSave = Promise.withResolvers<void>();
    const actions: Record<string, unknown>[] = [];
    const raster = "a".repeat(64);
    const candidate = {
        id: "p1-c1",
        page: 1,
        label: "person",
        label_title: "Физлица",
        text: "Учебный текст",
        raster_sha256: raster,
        regions: [[10, 10, 30, 30]],
    };
    const review = {
        analysis_id: "analysis",
        source_sha256: "source",
        runtime_digest: "runtime",
        selected_types: ["person"],
        pages: [
            {
                page: 1,
                width: 200,
                height: 200,
                raster_sha256: raster,
                ocr_status: "ready",
                candidates: [candidate],
                blocks: [],
            },
        ],
    };
    await page.route("**/api/pdf/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        const method = route.request().method();
        if (path === "/api/pdf/features")
            return route.fulfill({
                json: { mask: true, convert: true, basic: true, enhanced: false, strict: false },
            });
        if (path === "/api/pdf/reviews" && method === "POST")
            return route.fulfill({
                status: 202,
                json: { job_id: REVIEW, status_url: `/api/pdf/jobs/${REVIEW}` },
            });
        if (path === `/api/pdf/jobs/${REVIEW}/draft`) {
            if (method === "PUT") {
                const body = route.request().postDataJSON() as {
                    revision: number;
                    draft: Record<string, unknown>;
                };
                if (body.revision !== revision)
                    return route.fulfill({
                        status: 409,
                        json: { code: "pdf_draft_conflict", detail: "Конфликт." },
                    });
                if (holdSave) await releaseSave.promise;
                draft = body.draft;
                revision += 1;
            }
            return route.fulfill({ json: { revision, draft } });
        }
        if (path === `/api/pdf/jobs/${REVIEW}/actions` && method === "POST") {
            actions.push(route.request().postDataJSON() as Record<string, unknown>);
            return route.fulfill({
                status: 202,
                json: { job_id: OUTPUT, status_url: `/api/pdf/jobs/${OUTPUT}` },
            });
        }
        if (path.endsWith("/page-0001.png"))
            return route.fulfill({
                contentType: "image/png",
                body: Buffer.from(
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lGcAAAAASUVORK5CYII=",
                    "base64",
                ),
            });
        if (path === `/api/pdf/jobs/${REVIEW}` || path === `/api/pdf/jobs/${OUTPUT}`)
            return route.fulfill({
                json: {
                    job_id: path.endsWith(REVIEW) ? REVIEW : OUTPUT,
                    kind: "review_pdf",
                    status: "succeeded",
                    phase: "completed",
                    progress: 100,
                    error_code: null,
                    error_detail: null,
                    processing_profile: "basic",
                    review: path.endsWith(REVIEW) ? review : null,
                },
            });
        return route.abort();
    });
    await page.goto("/");
    await page.getByRole("radio", { name: "PDF · скан" }).click();
    await page.locator('input[type="file"][accept*=".pdf"]').setInputFiles({
        name: "scan.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-synthetic"),
    });
    await page.getByRole("button", { name: "Начать распознавание" }).click();
    await expect(page.getByRole("heading", { name: /Найденные области/ })).toBeVisible();
    await page.getByRole("button", { name: "Подтвердить и подготовить PDF" }).click();
    await expect(page.locator(".pdf-workspace__error")).toContainText(
        "Подтвердите проверку каждой страницы",
    );
    expect(actions).toHaveLength(0);
    await expect.poll(() => revision).toBeGreaterThan(0);
    holdSave = true;
    await page.getByRole("button", { name: "Принять", exact: true }).click();
    await page.getByRole("checkbox", { name: /Я проверил страницу/ }).check();
    const close = page.getByRole("button", { name: "Вернуться к файлу" });
    await close.click();
    await expect(close).toBeDisabled();
    expect(draft).not.toBeNull();
    holdSave = false;
    releaseSave.resolve();
    await page.getByRole("button", { name: "Вернуться к проверке PDF" }).click();
    await expect(page.getByRole("checkbox", { name: /Я проверил страницу/ })).toBeChecked();
    await page.getByRole("button", { name: "Подтвердить и подготовить PDF" }).click();
    await expect(page.getByRole("button", { name: "Скачать PDF" })).toBeVisible();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toBeDefined();
    expect(actions[0]!.draft_revision).toBe(revision);
    expect((actions[0]!.request as { manual_reviewed: number[] }).manual_reviewed).toEqual([1]);
});
