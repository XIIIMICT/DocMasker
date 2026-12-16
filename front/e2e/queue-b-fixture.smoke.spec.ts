import { expect, test } from "@playwright/test";

test.skip(process.env.E2E_BASE_URL !== "http://127.0.0.1:5017", "Synthetic fixture only");

test("queue B preserves identity and focus across refresh and confirms deletion", async ({
    page,
}) => {
    await page.goto("/");
    const queue = page.getByRole("region", { name: "Очередь обработки" });
    await expect(queue.getByText("Показано 5 из 5")).toBeVisible();
    const names = queue.getByRole("button", { name: "Синтетический.docx", exact: true });
    await names.nth(1).click();
    await names.nth(1).focus();
    await expect(queue.getByRole("complementary")).toContainText("office-b");
    await page.waitForTimeout(3300);
    await expect(names.nth(1)).toBeFocused();
    await expect(queue.getByRole("complementary")).toContainText("office-b");
    await expect(queue.getByRole("row").nth(2)).toContainText("Повышенный");
    await expect(page.getByRole("button", { name: "Очистить очередь", exact: true })).toHaveCount(
        0,
    );
    await expect(page.getByRole("menuitem", { name: "Очистить очередь", exact: true })).toHaveCount(
        0,
    );
    await queue.getByRole("button", { name: "Действия очереди", exact: true }).click();
    const menu = page.getByRole("menu", { name: "Действия очереди" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Очистить очередь", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.getByRole("button", { name: "Отмена", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(await page.locator("body").getAttribute("data-mutation-calls")).toBeNull();
    await expect(queue.getByText("Показано 5 из 5")).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Очистить очередь", exact: true })).toHaveCount(
        0,
    );
    await queue.getByRole("button", { name: "Добавить файлы", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Добавить файлы" })).toBeVisible();
    await page.getByRole("button", { name: "Закрыть", exact: true }).click();
    await queue.getByLabel("Поиск по названию файла").fill(".pdf");
    await expect(queue.getByText("Показано 1 из 5")).toBeVisible();
    await expect(queue.getByRole("row").last()).toContainText(/62\s*%/);
});
test("narrow queue opens Drawer without horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByText("Показано 5 из 5")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
    );
    await expect(page.getByRole("button", { name: "Очистить очередь", exact: true })).toHaveCount(
        0,
    );
    await page.getByRole("button", { name: "Действия очереди", exact: true }).click();
    await page
        .getByRole("menu", { name: "Действия очереди" })
        .getByRole("menuitem", { name: "Очистить очередь", exact: true })
        .click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.getByRole("button", { name: "Отмена", exact: true }).click();
    expect(await page.locator("body").getAttribute("data-mutation-calls")).toBeNull();
    await page.getByRole("button", { name: "Подробнее", exact: true }).first().click();
    await expect(page.getByRole("dialog", { name: "Детали задания" })).toBeVisible();
    await expect(page.getByRole("dialog")).toContainText("office-a");
    await page.getByRole("button", { name: "Закрыть", exact: true }).click();
});

test("measured and unknown progress stay accessible and polling keeps the absolute deadline", async ({
    page,
}) => {
    await page.clock.install({ time: new Date("2026-12-16T12:00:00Z") });
    await page.goto("/");
    await expect(page.getByText("Показано 5 из 5")).toBeVisible();
    const pdf = page.getByRole("row").filter({ hasText: "Синтетический.pdf" });
    const measured = pdf.getByRole("progressbar", { name: "Прогресс задания pdf-a" });
    await expect(measured).toHaveAttribute("aria-valuenow", "62");
    await expect(measured).toContainText(/62\s*%/);
    await expect(measured.locator('[data-slot="progress-bar-fill"]')).toBeVisible();
    const unknown = page
        .getByRole("row")
        .filter({ has: page.getByRole("button", { name: "Синтетический.docx", exact: true }) })
        .nth(2)
        .getByRole("progressbar");
    await expect(unknown).toHaveAccessibleName("Прогресс задания office-c");
    await expect(unknown).not.toHaveAttribute("aria-valuenow");
    await expect(unknown).not.toContainText("%");
    await expect(page.getByRole("row").nth(1).getByRole("progressbar")).toHaveCount(0);
    const deadline = () =>
        page.evaluate(
            async () => (await (await fetch("/api/review-pdf")).json()).documents[0].expires_at,
        );
    const absolute = await deadline();
    await expect(pdf).toContainText("через 7 мин");
    await page.clock.fastForward(60_000);
    await expect(pdf).toContainText("через 6 мин");
    expect(await deadline()).toBe(absolute);
    await page.clock.fastForward(360_001);
    await expect(pdf).toContainText("Срок истёк");
    expect(await deadline()).toBe(absolute);
    await expect(pdf.getByRole("progressbar")).toHaveCount(0);
    await expect(pdf).not.toContainText(/62\s*%/);
});

test("review button invokes only onReview for the selected Office ID", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByText("Показано 5 из 5")).toBeVisible();
    const row = page
        .getByRole("row")
        .filter({ has: page.getByRole("button", { name: "Синтетический.docx", exact: true }) })
        .first();
    await expect(page.locator("#review-result")).toBeEmpty();
    await row.getByRole("button", { name: "Открыть рецензию", exact: true }).click();
    await expect(page.locator("#review-result")).toHaveText("Открыт office-a");
    await expect(page.locator("#review-result")).toHaveAttribute("data-calls", "1");
    expect(await page.locator("body").getAttribute("data-mutation-calls")).toBeNull();
    await expect(page.getByText("Показано 5 из 5")).toBeVisible();
});
