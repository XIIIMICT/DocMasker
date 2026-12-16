import { expect, test } from "@playwright/test";

const pdfId = "00000000-0000-4000-8000-000000000001";
const officeId = "00000000-0000-4000-8000-000000000002";
const batchId = "00000000-0000-4000-8000-000000000003";

test("queue removal confirms, preserves cancellation and reports partial cleanup", async ({
    page,
    context,
    baseURL,
}) => {
    test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires isolated temporary entry");
    let cleared = false;
    let calls = 0;
    let removedPdf = false;
    await page.route("**/api/office/features", (route) =>
        route.fulfill({
            json: { confirmation: true, original_recovery: true, batch: true, basic_pdf: true },
        }),
    );
    await page.route("**/api/jobs/documents", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/office/documents-overview", (route) =>
        route.fulfill({
            json: {
                documents: cleared
                    ? []
                    : [
                          {
                              id: officeId,
                              filename: "synthetic.docx",
                              kind: "docx",
                              bytes: 42,
                              selected_types: [],
                              review: null,
                              revision: 1,
                              error_code: null,
                              state: "ready",
                              expires_at: new Date(Date.now() + 3600000).toISOString(),
                              decisions: [],
                          },
                      ],
            },
        }),
    );
    await page.route("**/api/office/batches", (route) =>
        route.fulfill({
            json: {
                batches: cleared
                    ? []
                    : [
                          {
                              id: batchId,
                              filename: "synthetic.zip",
                              bytes: 42,
                              state: "ready",
                              entries: [],
                              expires_at: new Date(Date.now() + 3600000).toISOString(),
                          },
                      ],
            },
        }),
    );
    await page.route("**/api/review-pdf", (route) =>
        route.fulfill({
            json: {
                documents:
                    cleared || removedPdf
                        ? []
                        : [
                              {
                                  id: pdfId,
                                  filename: "synthetic.pdf",
                                  status: "running",
                                  phase: "detection",
                                  progress: 10,
                                  expires_at: Date.now() / 1000 + 3600,
                                  profile: "enhanced",
                              },
                          ],
            },
        }),
    );
    await page.route(`**/api/office/queue/pdf/${pdfId}`, (route) => {
        removedPdf = true;
        return route.fulfill({ json: { deletion_pending: true } });
    });
    await page.route("**/api/office/queue", (route) => {
        calls++;
        cleared = calls > 1;
        return route.fulfill({ json: { deleted: 2, pending: 1, failed: cleared ? 0 : 1 } });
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
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await page.getByRole("button", { name: "Документы", exact: true }).click();
    await page.getByRole("button", { name: "Очередь обработки", exact: true }).click();
    const queue = page.getByRole("region", { name: "Очередь обработки" });
    await expect(queue.locator("tbody > tr")).toHaveCount(3);
    await queue.getByRole("button", { name: "Действия очереди" }).click();
    await page
        .getByRole("menu", { name: "Действия очереди" })
        .getByRole("menuitem", { name: "Очистить очередь", exact: true })
        .click();
    await page.getByRole("button", { name: "Отмена", exact: true }).click();
    expect(calls).toBe(0);
    await queue.getByRole("button", { name: "synthetic.pdf", exact: true }).click();
    await queue
        .getByRole("complementary")
        .getByRole("button", { name: "Удалить", exact: true })
        .click();
    await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Удалить", exact: true })
        .click();
    await expect(queue.getByRole("status")).toContainText("Ожидаем завершения отмены");
    await expect(queue.locator("tbody > tr")).toHaveCount(2);
    await queue.getByRole("button", { name: "Действия очереди" }).click();
    await page
        .getByRole("menu", { name: "Действия очереди" })
        .getByRole("menuitem", { name: "Очистить очередь", exact: true })
        .click();
    await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Удалить", exact: true })
        .click();
    await expect(queue.getByRole("status")).toContainText("Часть заданий не удалена");
    await queue.getByRole("button", { name: "Действия очереди" }).click();
    await page
        .getByRole("menu", { name: "Действия очереди" })
        .getByRole("menuitem", { name: "Очистить очередь", exact: true })
        .click();
    await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Удалить", exact: true })
        .click();
    await expect(queue.getByText("Заданий пока нет.")).toBeVisible();
    expect(calls).toBe(2);
});
