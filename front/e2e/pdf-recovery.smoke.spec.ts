import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

import { expect, test } from "@playwright/test";

const root = process.env.PDF_RECOVERY_ARTIFACTS;
const source = process.env.PDF_OCR_ACCEPTANCE_FILE;

test("opt-in PDF has real separate downloads, exact counterpart restoration and unchanged irreversible default", async ({
    page,
    context,
}) => {
    test.skip(!root || !source, "Requires an isolated synthetic PDF and evidence directory");
    test.setTimeout(300000);
    page.setDefaultTimeout(20000);
    mkdirSync(root!, { recursive: true });
    await context.request.post("/api/auth/temporary", {
        headers: { Origin: process.env.AUTH_APP_ORIGIN! },
        maxRedirects: 0,
    });
    let review: any, request: any;
    page.on("response", async (r) => {
        if (/\/api\/pdf-review\/[^/]+$/.test(r.url()) && r.ok()) review = await r.json();
    });
    page.on("request", (r) => {
        if (r.url().endsWith("/api/apply-pdf-review")) request = r.postDataJSON();
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("tab", { name: /PDF/ }).first().click();
    const badDrop = await page.evaluateHandle(() => {
        const data = new DataTransfer();
        data.items.add(new File(["bad"], "bad.docx"));
        return data;
    });
    await page
        .getByText("Работа с PDF", { exact: true })
        .dispatchEvent("drop", { dataTransfer: badDrop });
    await expect(page.getByTestId("pdf-entry-drop").getByRole("alert")).toContainText(
        "нужен файл PDF",
    );
    expect(new URL(page.url()).pathname).toBe("/");
    const data = await page.evaluateHandle(
        (bytes) => {
            const value = new DataTransfer();
            value.items.add(
                new File([new Uint8Array(bytes)], "synthetic.pdf", { type: "application/pdf" }),
            );
            return value;
        },
        Array.from(readFileSync(source!)),
    );
    await page
        .getByText("Работа с PDF", { exact: true })
        .dispatchEvent("drop", { dataTransfer: data });
    await page.screenshot({ path: `${root}/profile-selection.png`, fullPage: true });
    if (process.env.NEXT_PUBLIC_MASKING_PROFILES !== "false") {
        await expect(
            page.getByRole("button", { name: "Начать анализ", exact: true }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
        await page.getByRole("checkbox", { name: "Суммы", exact: true }).press("Space");
        await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    } else {
        await page.getByRole("button", { name: "Снять всё", exact: true }).click();
        await page.getByRole("checkbox", { name: "Суммы", exact: true }).press("Space");
        await page.getByRole("button", { name: "Начать проверку PDF", exact: true }).click();
    }
    await expect.poll(() => review?.pages.length, { timeout: 150000 }).toBe(3);
    const candidates = review.pages.flatMap((p: any) => p.candidates);
    expect(review.pages[0].candidates.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < candidates.length; i++) {
        const card = page.getByTestId(`pdf-card-${candidates[i].id}`);
        const action = card.getByRole("button", {
            name: i === 0 ? "Принять" : "Отклонить",
            exact: true,
        });
        await expect(action).toBeEnabled();
        await action.click();
    }
    await expect(page.getByRole("radio", { name: "Необратимый PDF", exact: true })).toBeChecked();
    await page.getByRole("button", { name: "Сформировать PDF", exact: true }).click();
    await expect(page.getByRole("button", { name: "Скачать PDF", exact: true })).toBeVisible({
        timeout: 30000,
    });
    await expect(page.getByRole("button", { name: "Скачать YAML" })).not.toBeVisible();
    let download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать PDF", exact: true }).click();
    await (await download).saveAs(`${root}/irreversible.pdf`);
    await page.getByRole("button", { name: "Вернуться к проверке", exact: true }).click();
    await page.getByRole("radio", { name: "PDF с ключами восстановления", exact: true }).check();
    await expect(page.getByText("Принято: 1", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Сформировать PDF", exact: true }).click();
    await expect(page.getByRole("button", { name: "Скачать YAML" })).toBeVisible({
        timeout: 30000,
    });
    download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать PDF", exact: true }).click();
    await (await download).saveAs(`${root}/masked.pdf`);
    download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать YAML" }).click();
    await (await download).saveAs(`${root}/keys.yaml`);
    download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать ZIP-комплект" }).click();
    await (await download).saveAs(`${root}/bundle.zip`);
    writeFileSync(`${root}/review.json`, JSON.stringify(review));
    writeFileSync(`${root}/decisions.json`, JSON.stringify(request));
    for (const p of review.pages)
        writeFileSync(
            `${root}/canonical-${p.page}.png`,
            await (
                await context.request.get(`/api/pdf-review/${request.job_id}/pages/${p.page}`)
            ).body(),
        );
    await page.screenshot({ path: `${root}/reversible-result.png`, fullPage: true });
    await page.getByRole("button", { name: /Режим: Маскировка/ }).click();
    await page.getByRole("menuitemradio", { name: "Демаскировка", exact: true }).click();
    const recoveryPicker = page.getByLabel("Документ и YAML или ZIP-комплект", { exact: true });
    await recoveryPicker.setInputFiles([
        {
            name: "independent.pdf",
            mimeType: "application/pdf",
            buffer: readFileSync(`${root}/masked.pdf`),
        },
        {
            name: "different.yaml",
            mimeType: "application/yaml",
            buffer: readFileSync(`${root}/keys.yaml`),
        },
    ]);
    await page.getByRole("button", { name: "Восстановить PDF", exact: true }).click();
    await expect(page.getByRole("link", { name: "Скачать восстановленный PDF" })).toBeVisible({
        timeout: 30000,
    });
    download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Скачать восстановленный PDF" }).click();
    await (await download).saveAs(`${root}/restored.pdf`);
    const foreign = JSON.parse(readFileSync(`${root}/keys.yaml`, "utf8"));
    foreign.masked_sha256 = "0".repeat(64);
    await recoveryPicker.setInputFiles([
        {
            name: "same.pdf",
            mimeType: "application/pdf",
            buffer: readFileSync(`${root}/masked.pdf`),
        },
        {
            name: "same.yaml",
            mimeType: "application/yaml",
            buffer: Buffer.from(JSON.stringify(foreign)),
        },
    ]);
    await expect(page.getByRole("link", { name: "Скачать восстановленный PDF" })).not.toBeVisible();
    await page.getByRole("button", { name: "Восстановить PDF", exact: true }).click();
    await expect(page.getByTestId("pdf-recovery").getByRole("alert")).toContainText(
        "Ключи не подходят",
        { timeout: 30000 },
    );
    await expect(page.getByRole("link", { name: "Скачать восстановленный PDF" })).not.toBeVisible();
    await page.screenshot({ path: `${root}/foreign-refused.png`, fullPage: true });
});
