import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

import type { OfficeDocument } from "../src/features/office/api";

test("Word server review keeps accepted matches above the next suggestion", async ({
    page,
}, info) => {
    test.skip(!process.env.AUTH_APP_ORIGIN, "Requires local temporary entry");
    const names = ["Иван Учебников", "Иван Учебников", "Анна Примерова", "Олег Тестов"];
    const text = names.map((value, i) => (i === 0 ? `Оператор ${value}` : value));
    const blocks = text.map((value, i) => ({
        part: "word/document.xml",
        category: "body",
        container_index: i,
        paragraph_index: i,
        text: value,
    }));
    const proposals = blocks.map(({ text: value, ...block }, i) => ({
        ...block,
        id: `test-${i}`,
        container_text: value,
        node_ranges: [{ node_index: 0, start: value.indexOf(names[i]!), end: value.length }],
        label: "person",
        text: names[i]!,
        start: value.indexOf(names[i]!),
        end: value.length,
    }));
    const zip = await JSZip.loadAsync(
        await readFile(new URL("./fixtures/sample.docx", import.meta.url)),
    );
    const xml = await zip.file("word/document.xml")!.async("string");
    zip.file(
        "word/document.xml",
        xml.replace(
            /(<w:body>)[\s\S]*?(<\/w:body>)/,
            `$1${text.map((value) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`).join("")}$2`,
        ),
    );
    const source = await zip.generateAsync({ type: "nodebuffer" });
    const id = "11111111-1111-4111-8111-111111111111";
    let document: OfficeDocument = {
        id,
        kind: "docx",
        state: "ready",
        revision: 1,
        filename: "synthetic.docx",
        bytes: source.length,
        selected_types: ["person"],
        expires_at: "2030-01-01T00:00:00Z",
        error_code: null,
        decisions: [],
        review: { proposals, blocks },
    };
    await page.route("**/api/office/features", (route) =>
        route.fulfill({
            json: {
                confirmation: true,
                original_recovery: true,
                batch: false,
                rtf: false,
                xlsm: false,
                enhanced: true,
            },
        }),
    );
    await page.route("**/api/masking-profiles?format=docx", (route) =>
        route.fulfill({
            json: {
                format: "docx",
                registry_version: 1,
                storage_scope: "a".repeat(64),
                attributes: [{ id: "person", title: "Физлица", group: "personal" }],
                groups: [{ id: "personal", title: "Персональные данные" }],
                profiles: [
                    {
                        id: "ai",
                        name: "Передача в нейросеть",
                        description: "Синтетический профиль",
                        schema_version: 1,
                        profile_version: 2,
                        attribute_ids: ["person"],
                        builtin: true,
                    },
                ],
                limitations: [],
            },
        }),
    );
    await page.route("**/api/masking-profiles/snapshot", (route) =>
        route.fulfill({
            json: {
                ...route.request().postDataJSON(),
                schema_version: 1,
                snapshot_id: "a".repeat(64),
            },
        }),
    );
    await page.route("**/api/office/documents", (route) =>
        route.fulfill({ status: 202, json: document }),
    );
    await page.route(`**/api/office/documents/${id}/source`, (route) =>
        route.fulfill({
            contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            body: source,
        }),
    );
    await page.route(`**/api/office/documents/${id}`, (route) => {
        if (route.request().method() === "PATCH") {
            const body = route.request().postDataJSON();
            expect(body.revision).toBe(document.revision);
            document = { ...document, revision: document.revision + 1, decisions: body.decisions };
        }
        return route.fulfill({ json: document });
    });

    await page.goto("/login");
    await page.addLocatorHandler(
        page.getByRole("button", { name: "Закрыть инструкцию" }),
        (button) => button.click(),
    );
    await page.getByRole("radiogroup").getByText("Базовый", { exact: true }).click();
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await page.locator('input[accept*=".docx"]').setInputFiles({
        name: "synthetic.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        buffer: source,
    });
    await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
    const workspace = page.getByRole("region", { name: "Серверное подтверждение Office" });
    const suggestion = workspace
        .locator("article")
        .filter({ has: page.getByRole("button", { name: "Принять", exact: true }) });
    await expect(suggestion).toContainText("Вхождений в документе: 2");
    await suggestion.getByRole("button", { name: "Принять", exact: true }).click();
    const stack = workspace.getByRole("button", { name: /Принятые предложения/ });
    await expect(stack).toContainText("1");
    expect(document.decisions.map((decision) => decision.id)).toEqual(["test-0", "test-1"]);
    await expect(suggestion).toContainText("Анна Примерова");
    await workspace.getByRole("button", { name: "Обновить состояние" }).click();
    await expect(stack).toBeVisible();
    await stack.click();
    await page.screenshot({ path: info.outputPath("accepted-stack.png"), animations: "disabled" });
    await workspace.getByRole("button", { name: /Иван Учебников.*Принято вхождений: 2/ }).click();
    await expect(suggestion).toContainText("Иван Учебников");
    await suggestion.getByRole("button", { name: "Отменить решение" }).click();
    await expect(stack).toHaveCount(0);
    expect(document.decisions).toEqual([]);

    await suggestion.getByRole("button", { name: "Принять", exact: true }).click();
    await stack.click();
    await workspace.getByRole("button", { name: /Иван Учебников.*Принято вхождений: 2/ }).click();
    await suggestion.getByRole("button", { name: "Изменить фрагмент", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Изменить фрагмент" });
    await editor.getByRole("button", { name: "+ слово слева", exact: true }).click();
    await editor.getByRole("button", { name: "Сохранить границы", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(suggestion).toContainText("Оператор Иван Учебников");
    const corrected = document.decisions.find((decision) => decision.review_kind === "manual");
    expect(corrected?.text).toBe("Оператор Иван Учебников");
    expect(document.decisions.find((decision) => decision.id === "test-0")?.accepted).toBe(false);
    expect(document.decisions.find((decision) => decision.id === "test-1")?.accepted).toBe(true);

    await workspace.getByText("Предложения и сохранённые решения", { exact: true }).click();
    await workspace.getByRole("button", { name: /Анна Примерова/ }).click();
    await suggestion.getByRole("button", { name: "Отклонить", exact: true }).click();
    await workspace.getByRole("button", { name: "Принять всё (1)", exact: true }).click();
    await expect(workspace.getByRole("button", { name: "Подтвердить документ" })).toBeEnabled();
    expect(document.decisions.find((decision) => decision.id === "test-0")?.accepted).toBe(false);
    expect(document.decisions.find((decision) => decision.id === "test-2")?.accepted).toBe(false);
    expect(document.decisions.find((decision) => decision.id === "test-3")?.accepted).toBe(true);
    expect(document.decisions.find((decision) => decision.id === corrected?.id)?.accepted).toBe(
        true,
    );
});
