import { readFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";

type Kind = "docx" | "xlsx";
async function checkLayout(page: Page, kind: Kind, width: number) {
    const step = page.locator(
        kind === "docx" ? ".docx-review__step-card" : ".xlsx-review__step-card",
    );
    const panels = page
        .locator(
            kind === "docx"
                ? ".docx-review__document, .docx-review__sidebar"
                : ".xlsx-review__layout > *",
        )
        .filter({ visible: true });
    await expect
        .poll(
            async () => {
                const bar = await step.boundingBox();
                const boxes = await panels.evaluateAll((items) =>
                    items.map((item) => {
                        const r = item.getBoundingClientRect();
                        return {
                            x: r.x,
                            y: r.y,
                            width: r.width,
                            height: r.height,
                            bottom: r.bottom,
                        };
                    }),
                );
                if (!bar || bar.height < 35 || boxes.length !== 2) return false;
                return (
                    boxes.every(
                        (r) => r.y >= bar.y + bar.height - 1 && r.height > 100 && r.width > 100,
                    ) &&
                    (width < 1024
                        ? boxes[1].y >= boxes[0].bottom - 1
                        : Math.abs(boxes[0].y - boxes[1].y) < 2 &&
                          Math.abs(boxes[0].bottom - boxes[1].bottom) < 2)
                );
            },
            { message: `${kind} ${width}: steps stay above aligned review panes` },
        )
        .toBe(true);
    await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        .toBe(true);
    const header = step.locator('[data-slot="card-header"]');
    const buttons = header.getByRole("button");
    const rect = await header.boundingBox();
    for (const button of await buttons.all()) {
        const bounds = await button.boundingBox();
        if (bounds && rect)
            expect(bounds.y + bounds.height).toBeLessThanOrEqual(rect.y + rect.height + 1);
    }
}
for (const kind of ["docx", "xlsx"] as const)
    test(`${kind}: profile status, steps and review panels never overlap on steps 1/2/3`, async ({
        page,
        context,
    }, info) => {
        test.setTimeout(90000);
        test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires local test entry");
        await context.request.post("/api/auth/temporary", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            maxRedirects: 0,
        });
        await page.goto("/");
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
        await page.setInputFiles(`input[type=file][accept*=".${kind}"]`, {
            name: `synthetic-layout.${kind}`,
            mimeType: "application/octet-stream",
            buffer: await readFile(
                new URL(`./fixtures/review-attributes.${kind}`, import.meta.url),
            ),
        });
        await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
        await page.getByText("Физлица", { exact: true }).filter({ visible: true }).last().click();
        await page.getByRole("button", { name: "Назад к документу", exact: true }).click();
        for (const width of [1920, 1366, 768, 390]) {
            await page.setViewportSize({ width, height: width < 1024 ? 1024 : 900 });
            await checkLayout(page, kind, width);
        }
        await page.setViewportSize({ width: 1920, height: 1080 });
        await page.getByRole("button", { name: "Изменить профиль", exact: true }).click();
        await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
        const accept = page.getByRole("button", {
            name: kind === "docx" ? "Принять оставшиеся предложения" : "Принять все оставшиеся",
            exact: true,
        });
        await expect(accept).toBeEnabled({ timeout: 30000 });
        for (const width of [1920, 1366, 768, 390]) {
            await page.setViewportSize({ width, height: width < 1024 ? 1024 : 900 });
            await checkLayout(page, kind, width);
        }
        await page.setViewportSize({ width: 1920, height: 1080 });
        await accept.click();
        await expect(
            page.getByRole("button", { name: new RegExp(`^Только ${kind.toUpperCase()}`) }),
        ).toBeEnabled({ timeout: 30000 });
        for (const width of [1920, 1366, 768, 390]) {
            await page.setViewportSize({ width, height: width < 1024 ? 1024 : 900 });
            await checkLayout(page, kind, width);
        }
        await page.setViewportSize({ width: 1920, height: 1080 });
        await page.screenshot({
            path: info.outputPath(`${kind}-step-3-layout.png`),
            fullPage: true,
        });
    });
