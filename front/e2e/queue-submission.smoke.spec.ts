import { expect, test } from "@playwright/test";

for (const bulk of [false, true]) {
    test(`queue removal waits for ${bulk ? "bulk" : "individual"} submission`, async ({
        page,
        context,
        baseURL,
    }) => {
        test.skip(
            process.env.AUTH_ACCESS_MODE !== "temporary",
            "Requires isolated temporary entry",
        );
        await page.setViewportSize({ width: bulk ? 1366 : 390, height: 768 });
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
                json: {
                    confirmation: true,
                    original_recovery: true,
                    batch: false,
                    basic_pdf: true,
                },
            }),
        );
        await page.route("**/api/jobs/documents", (route) => route.fulfill({ json: [] }));
        await page.route("**/api/office/documents-overview", (route) =>
            route.fulfill({ json: { documents: [] } }),
        );
        await page.route("**/api/review-pdf", (route) =>
            route.fulfill({ json: { documents: [] } }),
        );
        await page.route("**/api/masking-profiles?format=docx", (route) =>
            route.fulfill({
                json: {
                    storage_scope: "a".repeat(64),
                    format: "docx",
                    registry_version: 1,
                    attributes: [
                        ["person", "Физлица", "personal"],
                        ["address", "Адреса", "personal"],
                        ["snils", "СНИЛС", "personal"],
                        ["passport_ru", "Паспорт РФ", "personal"],
                        ["organization", "Организации", "companies"],
                        ["amount", "Суммы", "finance"],
                        ["bank_details", "Банковские реквизиты", "finance"],
                        ["phone", "Номера телефонов", "contacts"],
                        ["email", "Email", "contacts"],
                        ["link", "Ссылки", "contacts"],
                    ].map(([id, title, group]) => ({
                        id,
                        title,
                        group,
                        support_status: "supported",
                    })),
                    groups: [
                        { id: "personal", title: "Персональные данные" },
                        { id: "companies", title: "Организации" },
                        { id: "finance", title: "Финансовые сведения" },
                        { id: "contacts", title: "Контактные сведения" },
                    ],
                    profiles: [
                        profile,
                        { ...profile, id: "external", name: "Передача третьим лицам" },
                        { ...profile, id: "public", name: "Публичное размещение" },
                    ],
                    limitations: [],
                },
            }),
        );
        const formats: string[] = [];
        await page.route("**/api/masking-profiles/snapshot", (route) => {
            const { format } = route.request().postDataJSON();
            formats.push(format);
            return route.fulfill({
                json: {
                    ...profile,
                    registry_version: 1,
                    format,
                    profile_id: "ai",
                    snapshot_id: "b".repeat(64),
                },
            });
        });
        let release = () => {};
        let started = () => {};
        const pending = new Promise<void>((resolve) => {
            release = resolve;
        });
        const submitted = new Promise<void>((resolve) => {
            started = resolve;
        });
        const payloads: string[] = [];
        await page.route("**/api/office/documents", async (route) => {
            payloads.push(route.request().postData() ?? "");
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
        await queue.getByLabel("Файлы для очереди").setInputFiles(
            (bulk ? ["synthetic.docx", "synthetic.xlsx"] : ["synthetic.docx"]).map((name) => ({
                name,
                mimeType: "application/octet-stream",
                buffer: Buffer.from("synthetic-only"),
            })),
        );
        const setup = page.getByRole("dialog", { name: "Настройка анализа" });
        await expect(setup.getByText("Защита (ИБ) · Базовый · Зафиксирован")).toBeVisible();
        await expect(setup.getByRole("radio", { name: profile.name })).toBeChecked();
        await expect(setup.getByRole("checkbox")).toHaveCount(10);
        const start = setup.getByRole("button", {
            name: bulk ? "Начать для всех файлов (2)" : "Начать анализ",
            exact: true,
        });
        expect(await setup.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(
            true,
        );
        if (bulk) {
            await expect(start).toBeInViewport({ ratio: 1 });
            await expect(setup.getByText("Паспорт РФ", { exact: true })).toBeInViewport();
            expect(
                await setup.evaluate((dialog) => {
                    const wrapper = dialog.parentElement!;
                    return wrapper.scrollHeight <= wrapper.clientHeight + 1;
                }),
            ).toBe(true);
            const sum = setup.getByRole("checkbox", { name: "Суммы" });
            await sum.focus();
            await page.keyboard.press("Space");
            await expect(setup.getByText(/Изменён вручную/)).toBeVisible();
            await setup.getByRole("button", { name: "Сбросить к профилю" }).click();
            await expect(sum).not.toBeChecked();
        }
        await start.click();
        await submitted;
        try {
            await expect(queue.getByRole("button", { name: "Действия очереди" })).toBeDisabled();
        } finally {
            release();
        }
        await expect(queue.getByRole("button", { name: "Действия очереди" })).toBeEnabled();
        await expect(queue.getByText("Заданий пока нет.")).toBeVisible();
        expect(formats).toEqual(bulk ? ["docx", "xlsx"] : ["docx"]);
        expect(payloads).toHaveLength(bulk ? 2 : 1);
        for (const payload of payloads) {
            expect(payload).toContain('["person"]');
            expect(payload).toContain("basic");
        }
    });
}
