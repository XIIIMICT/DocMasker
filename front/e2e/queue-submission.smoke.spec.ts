import { expect, test } from "@playwright/test";

test("queue removal waits until an accepted upload finishes", async ({
    page,
    context,
    baseURL,
}) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires isolated temporary entry");
    const profile = {
        id: "ai",
        name: "Синтетический профиль",
        description: "Проверка очереди",
        schema_version: 1,
        profile_version: 1,
        attribute_ids: ["person"],
        builtin: true,
    };
    await page.route("**/api/office/features", (route) =>
        route.fulfill({
            json: { confirmation: true, original_recovery: true, batch: false, basic_pdf: true },
        }),
    );
    await page.route("**/api/jobs/documents", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/office/documents-overview", (route) =>
        route.fulfill({ json: { documents: [] } }),
    );
    await page.route("**/api/review-pdf", (route) => route.fulfill({ json: { documents: [] } }));
    await page.route("**/api/masking-profiles?format=docx", (route) =>
        route.fulfill({
            json: {
                storage_scope: "a".repeat(64),
                format: "docx",
                registry_version: 1,
                attributes: [
                    {
                        id: "person",
                        title: "Физлица",
                        group: "personal",
                        support_status: "supported",
                    },
                ],
                groups: [{ id: "personal", title: "Персональные данные" }],
                profiles: [profile],
                limitations: [],
            },
        }),
    );
    await page.route("**/api/masking-profiles/snapshot", (route) =>
        route.fulfill({
            json: {
                ...profile,
                registry_version: 1,
                format: "docx",
                profile_id: "ai",
                snapshot_id: "b".repeat(64),
            },
        }),
    );
    let release = () => {};
    let started = () => {};
    const pending = new Promise<void>((resolve) => {
        release = resolve;
    });
    const submitted = new Promise<void>((resolve) => {
        started = resolve;
    });
    await page.route("**/api/office/documents", async (route) => {
        started();
        await pending;
        await route.fulfill({
            json: { id: "00000000-0000-4000-8000-000000000001", state: "processing" },
        });
    });
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: baseURL! },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(303);
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("button", { name: "Документы", exact: true }).click();
    await page.getByRole("button", { name: "Очередь обработки", exact: true }).click();
    const queue = page.getByRole("region", { name: "Очередь обработки" });
    await queue
        .getByLabel("Файлы для очереди")
        .setInputFiles({
            name: "synthetic.docx",
            mimeType: "application/octet-stream",
            buffer: Buffer.from("synthetic-only"),
        });
    await queue.getByRole("button", { name: "Начать анализ", exact: true }).click();
    await submitted;
    try {
        await expect(queue.getByRole("button", { name: "Очистить очередь" })).toBeDisabled();
    } finally {
        release();
    }
    await expect(queue.getByRole("button", { name: "Очистить очередь" })).toBeEnabled();
    await expect(queue.getByText("Заданий пока нет.")).toBeVisible();
});
