import { readFile, writeFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

test("a temporary synthetic release file appears first without changing the component", async ({
    context,
    page,
}, testInfo) => {
    test.skip(
        process.env.E2E_HELP_CONTENT_FIXTURE !== "1",
        "Requires the isolated local watched frontend; restores the file in finally",
    );
    const file = new URL("../src/shared/help/releases.ru.json", import.meta.url);
    const original = await readFile(file, "utf8");
    expect(
        (
            await context.request.post("/api/auth/temporary", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                maxRedirects: 0,
            })
        ).status(),
    ).toBe(303);
    try {
        const source = JSON.parse(original);
        const notes = {
            title: "Синтетический выпуск",
            added: ["ТЕСТОВАЯ запись: проверка представления истории"],
            improved: [],
            fixed: [],
            important: [],
        };
        source.releases = [
            {
                ...notes,
                version: "0.0.3-test",
                releasedAt: "2026-01-03",
                audience: "internal",
                internalReason: "Без пользовательских изменений",
            },
            { ...notes, version: "0.0.2-test", releasedAt: "2026-01-02", audience: "operators" },
            { ...notes, version: "0.0.1-test", releasedAt: "2026-01-01", audience: "operators" },
        ];
        await writeFile(file, JSON.stringify(source, null, 4) + "\n");
        await expect
            .poll(
                async () => {
                    await page.goto("/");
                    await page
                        .getByRole("dialog")
                        .getByRole("button", { name: "Что нового", exact: true })
                        .click();
                    return page
                        .getByLabel("Опубликованные релизы", { exact: true })
                        .locator('[aria-label^="Версия"]')
                        .evaluateAll((nodes) =>
                            nodes.map((node) => node.getAttribute("aria-label")),
                        );
                },
                { timeout: 30_000 },
            )
            .toEqual(["Версия 0.0.2-test", "Версия 0.0.1-test"]);
        await expect(page.getByText("Последний релиз", { exact: true })).toBeVisible();
        await page.screenshot({
            path: testInfo.outputPath("synthetic-release-first.png"),
            animations: "disabled",
        });
    } finally {
        await writeFile(file, original);
    }
    expect(await readFile(file, "utf8")).toBe(original);
    await expect
        .poll(
            async () => {
                await page.goto("/");
                await page
                    .getByRole("dialog")
                    .getByRole("button", { name: "Что нового", exact: true })
                    .click();
                return page
                    .getByLabel("Опубликованные релизы", { exact: true })
                    .locator('[aria-label^="Версия"]')
                    .count();
            },
            { timeout: 30_000 },
        )
        .toBe(
            JSON.parse(original).releases.filter(
                (entry: { audience: string }) => entry.audience === "operators",
            ).length,
        );
});
