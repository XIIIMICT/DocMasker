import { readFileSync, writeFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

const fixture = process.env.PDF_OCR_ACCEPTANCE_FILE;

test("PDF: all selected entity types, independent duplicates and type changes require explicit review", async ({
    page,
    context,
}, info) => {
    test.setTimeout(180000);
    const attributes = process.env.PDF_OCR_ATTRIBUTES_FILE;
    test.skip(
        !attributes || process.env.AUTH_ACCESS_MODE !== "temporary",
        "Requires synthetic all-type scan",
    );
    await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    let review: any;
    let request: any;
    page.on("response", async (response) => {
        if (/\/api\/pdf-review\/[^/]+$/.test(response.url()) && response.ok())
            review = await response.json();
    });
    page.on("request", (event) => {
        if (event.url().endsWith("/api/apply-pdf-review")) request = event.postDataJSON();
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "attributes.pdf",
        mimeType: "application/pdf",
        buffer: readFileSync(attributes!),
    });
    await page.getByRole("button", { name: "Всё", exact: true }).click();
    await page.getByRole("button", { name: "Начать проверку PDF", exact: true }).click();
    await expect.poll(() => review?.pages[0]?.candidates.length, { timeout: 120000 }).toBe(11);
    expect(new Set(review.pages[0].candidates.map((c: any) => c.label)).size).toBe(10);
    const people = review.pages[0].candidates.filter((c: any) => c.label === "person");
    const first = page.getByTestId(`pdf-card-${people[0].id}`);
    await expect(first.getByRole("button", { name: "Принять", exact: true })).toBeEnabled();
    await first.getByRole("button", { name: "Принять", exact: true }).click();
    await page.screenshot({ path: info.outputPath("next-proposal-and-stack.png"), fullPage: true });
    await expect(page.getByTestId(`pdf-card-${people[1].id}`)).toContainText("На проверке");
    const org = review.pages[0].candidates.find((c: any) => c.label === "organization");
    const card = page.getByTestId(`pdf-card-${org.id}`);
    await card.getByRole("button", { name: "Принять", exact: true }).click();
    await page.getByRole("button", { name: /Принятые предложения/ }).click();
    await page
        .getByRole("button", { name: new RegExp(org.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })
        .first()
        .click();
    await card.getByRole("button", { name: "Тип области PDF", exact: true }).click();
    await page.getByRole("menuitem", { name: "Адреса", exact: true }).click();
    await expect(card).toContainText("На проверке");
    await expect(card).toContainText("Тип области изменён вручную");
    await card.getByRole("button", { name: "Принять", exact: true }).click();
    for (const candidate of review.pages[0].candidates) {
        if ([people[0].id, org.id].includes(candidate.id)) continue;
        await page
            .getByTestId(`pdf-card-${candidate.id}`)
            .getByRole("button", { name: "Отклонить", exact: true })
            .click();
    }
    await page.screenshot({ path: info.outputPath("all-types-review.png"), fullPage: true });
    await page.getByRole("button", { name: "Сформировать PDF", exact: true }).click();
    await expect(page.getByRole("button", { name: "Скачать PDF", exact: true })).toBeEnabled({
        timeout: 30000,
    });
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать PDF", exact: true }).click();
    await (await download).saveAs(info.outputPath("attributes-after.pdf"));
    expect(request.decisions.find((c: any) => c.id === org.id)).toMatchObject({
        label: "address",
        decision: "accepted",
        review_kind: "manual",
        value: null,
    });
    expect(request.decisions.find((c: any) => c.id === people[1].id).decision).toBe("rejected");
    writeFileSync(info.outputPath("review.private.json"), JSON.stringify(review));
    writeFileSync(info.outputPath("decisions.private.json"), JSON.stringify(request));
    const image = await context.request.get(`/api/pdf-review/${request.job_id}/pages/1`);
    writeFileSync(info.outputPath("canonical-1.png"), await image.body());
    await page.screenshot({ path: info.outputPath("all-types-result.png"), fullPage: true });
});

test("PDF: delayed preview, independent rotated duplicates, failed page manual review and real download", async ({
    page,
    context,
}, info) => {
    test.setTimeout(180000);
    page.setDefaultTimeout(15000);
    test.skip(
        !fixture || process.env.AUTH_ACCESS_MODE !== "temporary",
        "Requires synthetic local PDF and temporary test entry",
    );
    const login = await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    expect(login.headers().location).not.toContain("error=");
    let review: any;
    let lastApply: any;
    page.on("request", (request) => {
        if (request.url().endsWith("/api/apply-pdf-review")) lastApply = request.postDataJSON();
    });
    page.on("response", async (response) => {
        if (/\/api\/pdf-review\/[^/]+$/.test(response.url()) && response.ok())
            review = await response.json();
    });
    await page.route("**/api/pdf-review/*/pages/1", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        await route.continue();
    });
    await page.goto("/");
    console.info("PDF acceptance: page loaded");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.setInputFiles('input[type="file"][accept=".pdf,application/pdf"]', {
        name: "synthetic.pdf",
        mimeType: "application/pdf",
        buffer: readFileSync(fixture!),
    });
    await page.getByRole("button", { name: "Снять всё", exact: true }).click();
    await page.getByText("Суммы", { exact: true }).click();
    console.info("PDF acceptance: file loaded, money enabled");
    await page.getByRole("button", { name: "Начать проверку PDF", exact: true }).click();
    await expect(page.getByText("Готовим предпросмотр…", { exact: true }).first()).toBeVisible();
    console.info("PDF acceptance: analysis requested");
    await expect(page.getByTestId("pdf-card-p1-c1")).toBeVisible({ timeout: 120000 });
    const first = page.getByTestId("pdf-card-p1-c1");
    await expect(first.getByRole("button", { name: "Принять", exact: true })).toBeDisabled();
    await expect(first.getByRole("button", { name: "Принять", exact: true })).toBeEnabled();
    await first.getByRole("button", { name: "Принять", exact: true }).click();
    await expect(page.getByText("Принято: 1", { exact: true })).toBeVisible();
    const second = page.getByTestId("pdf-card-p1-c2");
    await expect(second).toContainText("На проверке");
    await expect(
        page.getByTestId("pdf-cards").locator('[data-testid^="pdf-card-"]').first(),
    ).toHaveAttribute("data-testid", "pdf-card-p1-c2");
    await expect(page.locator("#pdf-region-p1-c2")).toHaveAttribute("aria-pressed", "true");
    const region = await page.locator("#pdf-region-p1-c2").boundingBox();
    const surface = await page.getByTestId("pdf-scroll").boundingBox();
    expect(region!.y).toBeGreaterThanOrEqual(surface!.y - 2);
    expect(region!.y + region!.height).toBeLessThanOrEqual(surface!.y + surface!.height + 2);
    await second.getByRole("button", { name: "Отклонить", exact: true }).click();
    await expect.poll(() => review?.pages.length).toBe(3);
    expect(review.pages[0].candidates).toHaveLength(2);
    expect(review.pages[2].ocr_status).toBe("error");
    const secondPage = review.pages[1].candidates;
    if (secondPage.length) {
        await expect(page.getByText("Страница 2 / 3", { exact: true })).toBeVisible();
        await expect(page.locator(`#pdf-region-${secondPage[0].id}`)).toHaveAttribute(
            "aria-pressed",
            "true",
        );
    }
    for (const candidate of secondPage) {
        const card = page.getByTestId(`pdf-card-${candidate.id}`);
        await card.getByRole("button", { name: "Отклонить", exact: true }).click();
    }
    await expect(
        page.getByRole("button", { name: "Сформировать PDF", exact: true }),
    ).toBeDisabled();
    // Direct requests cannot bypass the failed-page gate.
    const forged = await context.request.post("/api/apply-pdf-review", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        data: {
            job_id: new URL(
                (await page.locator('img[alt^="Скан страницы"]').getAttribute("src"))!,
                "http://test",
            ).pathname.split("/")[3],
            analysis_id: review.analysis_id,
            source_sha256: review.source_sha256,
            selected_types: review.selected_types,
            decisions: review.pages.flatMap((p: any) =>
                p.candidates.map((c: any) => ({ ...c, decision: "rejected" })),
            ),
            manual_reviewed: [],
        },
    });
    expect(forged.status()).toBe(422);
    expect((await forged.json()).code).toBe("pdf_page_unreviewed");
    // Move to the failed third page. It must remain visible.
    while (!(await page.getByText("Страница 3 / 3", { exact: true }).isVisible()))
        await page.getByRole("button", { name: "Следующая", exact: true }).click();
    await expect(page.getByText("OCR не прочитал страницу.", { exact: false })).toBeVisible();
    const image = page.getByRole("img", { name: "Скан страницы 3", exact: true });
    await expect(image).toBeVisible();
    await expect(page.getByRole("button", { name: "Добавить ручную маску" })).toBeEnabled();
    await page.getByRole("button", { name: "Увеличить масштаб" }).click();
    await page.getByRole("button", { name: "Добавить ручную маску" }).click();
    const overlay = page.getByRole("group", { name: "Области страницы 3", exact: true });
    const b = (await overlay.boundingBox())!;
    const meta = review.pages[2];
    const rect = [110, 395, 460, 450];
    await page.mouse.move(
        b.x + (rect[0] / meta.width) * b.width,
        b.y + (rect[1] / meta.height) * b.height,
    );
    await page.mouse.down();
    await page.mouse.move(
        b.x + (rect[2] / meta.width) * b.width,
        b.y + (rect[3] / meta.height) * b.height,
        { steps: 10 },
    );
    await page.mouse.up();
    const manual = page.locator('[data-testid^="pdf-card-manual-"]');
    await expect(manual).toContainText("На проверке");
    await manual.getByRole("button", { name: "Принять", exact: true }).click();
    await page.getByText("Ручная проверка страницы завершена", { exact: true }).click();
    await expect(page.getByRole("button", { name: "Сформировать PDF", exact: true })).toBeEnabled();
    await expect(page.getByText("Проверка данных PDF", { exact: true })).toBeInViewport({
        ratio: 1,
    });
    await page.screenshot({ path: info.outputPath("pdf-review.png"), fullPage: true });
    await page.getByRole("button", { name: "Сформировать PDF", exact: true }).click();
    await expect(page.getByRole("button", { name: "Скачать PDF", exact: true })).toBeEnabled({
        timeout: 30000,
    });
    await expect(page.getByLabel("Статистика проверки документа")).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать PDF", exact: true }).click();
    await (await download).saveAs(info.outputPath("acceptance-after.pdf"));
    writeFileSync(info.outputPath("review.private.json"), JSON.stringify(review));
    writeFileSync(info.outputPath("decisions.private.json"), JSON.stringify(lastApply));
    for (const metadata of review.pages) {
        const image = await context.request.get(
            `/api/pdf-review/${lastApply.job_id}/pages/${metadata.page}`,
        );
        expect(image.ok()).toBe(true);
        writeFileSync(info.outputPath(`canonical-${metadata.page}.png`), await image.body());
    }
    await page.screenshot({ path: info.outputPath("pdf-result.png"), fullPage: true });
    await page.getByRole("tab", { name: "Шаг 2", exact: true }).click();
    await page.getByRole("button", { name: /Принятые предложения/ }).click();
    await page.getByRole("button", { name: "Стр. 3 · Ручная область", exact: true }).click();
    await expect(manual).toContainText("Принято");
    await manual.getByRole("button", { name: "Изменить область", exact: true }).click();
    // A changed region is pending again and invalidates the previous result.
    const changed = (await overlay.boundingBox())!;
    await page.mouse.move(
        changed.x + (100 / meta.width) * changed.width,
        changed.y + (380 / meta.height) * changed.height,
    );
    await page.mouse.down();
    await page.mouse.move(
        changed.x + (470 / meta.width) * changed.width,
        changed.y + (460 / meta.height) * changed.height,
        { steps: 8 },
    );
    await page.mouse.up();
    await expect(manual).toContainText("На проверке");
    await expect(page.getByRole("tab", { name: "Шаг 3", exact: true })).toBeDisabled();
});

test("PDF: source review remains usable at phone, tablet and desktop widths in both themes", async ({
    page,
    context,
}, info) => {
    test.setTimeout(120000);
    test.skip(
        !fixture || process.env.AUTH_ACCESS_MODE !== "temporary",
        "Requires the local synthetic fixture",
    );
    await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /PDF/ }).click();
    await page.setInputFiles('input[accept=".pdf,application/pdf"]', {
        name: "synthetic.pdf",
        mimeType: "application/pdf",
        buffer: readFileSync(fixture!),
    });
    await page.getByRole("button", { name: "Снять всё", exact: true }).click();
    await page.getByText("Суммы", { exact: true }).click();
    await page.getByRole("button", { name: "Начать проверку PDF", exact: true }).click();
    await expect(page.getByTestId("pdf-card-p1-c1")).toBeVisible({ timeout: 90000 });
    for (const width of [1440, 1024, 390])
        for (const theme of ["Светлая", "Тёмная"]) {
            await page.setViewportSize({ width, height: 900 });
            await page.getByRole("tab", { name: theme, exact: true }).click();
            await expect(page.getByRole("tab", { name: theme, exact: true })).toHaveAttribute(
                "aria-selected",
                "true",
            );
            expect(
                await page.evaluate(() => document.documentElement.scrollWidth),
            ).toBeLessThanOrEqual(width + 2);
            const action = page.getByRole("button", { name: "Сформировать PDF", exact: true });
            await action.scrollIntoViewIfNeeded();
            await expect(action).toBeInViewport({ ratio: 1 });
            await page.screenshot({
                path: info.outputPath(`pdf-${width}-${theme}.png`),
                fullPage: true,
            });
        }
});
