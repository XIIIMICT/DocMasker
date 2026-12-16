import { readFile, mkdir } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";

const report = process.env.SECRET_UI_REPORT;
const key = "kashtanka.secret-presentation";

test("alternative login preserves live retention notice and errors in the same secret splash", async ({
    page,
}) => {
    await page.addInitScript(({ key }) => localStorage.setItem(key, "on"), { key });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto("/login/alternative?error=setup");
    await expect(
        page.getByRole("alert").filter({ hasText: "Вход пока не настроен" }),
    ).toBeVisible();
    await expect(page.getByRole("note")).toContainText(
        "Закрытие вкладки не гарантирует немедленного удаления",
    );
    await expect(page.getByRole("button", { name: "Войти", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Обычный режим" }).click();
    await expect(page.getByRole("heading", { name: "Вход в «Каштанку»" })).toBeVisible();
});
async function shot(page: Page, name: string) {
    if (!report) return;
    await mkdir(report, { recursive: true });
    await page.screenshot({
        path: `${report}/${name}.png`,
        animations: "disabled",
        fullPage: true,
    });
}
async function syncMode(page: Page, enabled: boolean) {
    // Exercise the real cross-tab storage subscription, without application test hooks.
    await page.evaluate(
        ({ key, enabled }) => {
            localStorage.setItem(key, enabled ? "on" : "off");
            window.dispatchEvent(new StorageEvent("storage", { key }));
        },
        { key, enabled },
    );
    await expect(page.locator("html")).toHaveAttribute("data-secret", enabled ? "on" : "off");
}
async function noOverflow(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
    );
}

test("seven login activations, keyboard, real entry, persistence and ordinary appearance restoration", async ({
    page,
    context,
}) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: 1920, height: 1080 });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/login");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "corporate");
    await expect(page.locator("html")).toHaveAttribute("data-secret", "off");
    await page.getByRole("tab", { name: "Текущая палитра" }).click();
    await page.evaluate(() => localStorage.setItem("theme", "light"));
    await shot(page, "normal-login-1920");
    const dog = page.getByRole("button", { name: "Каштанка среди документов", exact: true });
    for (let i = 0; i < 6; i++) await dog.click();
    await expect(page.locator("html")).toHaveAttribute("data-secret", "off");
    await dog.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-secret", "on");
    await expect(page.getByRole("button", { name: "Обычный режим" })).toBeFocused();
    await expect(page.getByRole("button", { name: "Войти", exact: true })).toHaveCSS(
        "background-color",
        "rgb(255, 211, 91)",
    );
    await expect(
        page.getByText(/Закрытие вкладки не гарантирует немедленного удаления/),
    ).toBeVisible();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-secret", "on");
    await shot(page, "secret-login-1920");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow(page);
    await shot(page, "secret-login-390");
    const response = page.waitForResponse((r) => r.url().endsWith("/api/auth/temporary"));
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    expect((await response).headers()["cache-control"]).toBe("no-store");
    await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-secret", "on");
    const session = await context.request.get("/api/session");
    expect(session.status()).toBe(200);
    expect(session.headers()["cache-control"]).toBe("no-store");

    const input = page.getByRole("textbox", { name: "Данные для маскировки", exact: true });
    const confirmProfile = page.getByRole("button", { name: "Подтвердить профиль", exact: true });
    await expect(input.or(confirmProfile)).toBeVisible();
    if (await confirmProfile.isVisible()) {
        await page
            .getByRole("radiogroup", { name: "Профиль информационной безопасности" })
            .getByText("Базовый", { exact: true })
            .click();
        await confirmProfile.click();
    }
    await expect(page.getByRole("button", { name: "ИБ · Базовый", exact: true })).toBeEnabled();
    await expect(input).toBeEditable();

    await noOverflow(page);
    await shot(page, "secret-formats-390");
    await page.setViewportSize({ width: 1920, height: 1080 });
    await shot(page, "secret-formats-1920");
    await page.mouse.move(1200, 300);
    await page.keyboard.press("Escape");
    await input.fill("Синтетический черновик secret-fixture@example.test");
    await page.getByRole("button", { name: "Обычный режим" }).click();
    await expect(input).toHaveValue("Синтетический черновик secret-fixture@example.test");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "default");
    expect(await page.evaluate(() => localStorage.getItem("kashtanka.palette"))).toBe("default");
    await page.getByRole("tab", { name: "Тёмная", exact: true }).click();
    await syncMode(page, true);
    await page.getByRole("button", { name: "Обычный режим" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(input).toHaveValue("Синтетический черновик secret-fixture@example.test");
    await page.getByRole("tab", { name: "Корпоративная палитра" }).click();
    await syncMode(page, true);
    await page.getByRole("button", { name: "Обычный режим" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "corporate");
    await page.getByRole("tab", { name: "Светлая", exact: true }).click();
    await shot(page, "normal-restored-1920");
    expect(errors).toEqual([]);
});

for (const kind of ["docx", "xlsx"] as const)
    test(`secret ${kind}: profile, accepted decision, result and own recovery survive presentation changes`, async ({
        page,
        context,
    }, info) => {
        test.setTimeout(150000);
        await page.addInitScript(({ key }) => localStorage.setItem(key, "on"), { key });
        expect(
            (
                await context.request.post("/api/auth/temporary", {
                    headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                    maxRedirects: 0,
                })
            ).status(),
        ).toBe(303);
        await page.goto("/");
        await page.setViewportSize({ width: 1920, height: 1080 });
        await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
        await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
        await page.setInputFiles(`input[type=file][accept*=".${kind}"]`, {
            name: `synthetic-secret.${kind}`,
            mimeType: "application/octet-stream",
            buffer: await readFile(
                new URL(`./fixtures/review-attributes.${kind}`, import.meta.url),
            ),
        });
        await expect(
            page.getByRole("heading", { name: "Профиль маскирования", exact: true }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
        await page.getByText("Физлица", { exact: true }).filter({ visible: true }).last().click();
        await page
            .getByText("Организации", { exact: true })
            .filter({ visible: true })
            .last()
            .click();
        await shot(page, `secret-${kind}-profile-1920`);
        await page.getByRole("button", { name: "Обычный режим" }).click();
        await expect(page.getByRole("checkbox", { name: "Физлица", exact: true })).toBeChecked();
        await syncMode(page, true);
        await page.getByRole("button", { name: "Начать анализ", exact: true }).click();
        const accept = page.getByRole("button", {
            name: kind === "docx" ? "Принять оставшиеся предложения" : "Принять все оставшиеся",
            exact: true,
        });
        await expect(accept).toBeEnabled({ timeout: 60000 });
        await shot(page, `secret-${kind}-review-1920`);
        await page.setViewportSize({ width: 390, height: 844 });
        await noOverflow(page);
        await shot(page, `secret-${kind}-review-390`);
        await page.setViewportSize({ width: 1920, height: 1080 });
        const scans: string[] = [];
        page.on("request", (r) => {
            if (/\/api\/(review-(docx|xlsx)|preview-xlsx)$/.test(new URL(r.url()).pathname))
                scans.push(r.url());
        });
        // Individual acceptance must remain in the accepted stack across the mode change.
        const single = page
            .getByRole("button", { name: "Принять", exact: true })
            .filter({ visible: true })
            .first();
        await single.click();
        await expect(page.getByRole("button", { name: /Принятые предложения/ })).toBeVisible();
        await page.getByRole("button", { name: "Обычный режим" }).click();
        await expect(page.getByRole("button", { name: /Принятые предложения/ })).toBeVisible();
        await syncMode(page, true);
        expect(scans).toHaveLength(0);
        if (await accept.isEnabled()) await accept.click();
        const doc = page.getByRole("button", { name: new RegExp(`^Только ${kind.toUpperCase()}`) });
        await expect(doc).toBeEnabled({ timeout: 30000 });
        await shot(page, `secret-${kind}-result-1920`);
        await page.getByRole("button", { name: "Обычный режим" }).click();
        await expect(doc).toBeEnabled();
        await syncMode(page, true);
        const downloaded = [];
        for (const [button, suffix] of [
            [doc, kind],
            [page.getByRole("button", { name: /^Только ключи/ }), "yaml"],
            [
                page.getByRole("button", {
                    name: new RegExp(`^${kind.toUpperCase()} \\+ ключи в ZIP`),
                }),
                "zip",
            ],
        ] as const) {
            const event = page.waitForEvent("download");
            await button.click();
            const d = await event;
            await d.saveAs(info.outputPath(`secret.${suffix}`));
            downloaded.push(await readFile((await d.path())!));
        }
        const restored = await context.request.post("/api/unmask-file", {
            headers: { Origin: process.env.AUTH_APP_ORIGIN! },
            multipart: {
                file: {
                    name: `masked.${kind}`,
                    mimeType: "application/octet-stream",
                    buffer: downloaded[0],
                },
                keys: downloaded[1].toString(),
            },
        });
        expect(restored.status()).toBe(200);
        expect(restored.headers()["cache-control"]).toBe("no-store");
        const zip = await JSZip.loadAsync(await restored.body());
        expect(Object.keys(zip.files).some((n) => n.endsWith(`.${kind}`))).toBe(true);
        const restoredDocument = await JSZip.loadAsync(
            await zip
                .file(Object.keys(zip.files).find((n) => n.endsWith(`.${kind}`))!)!
                .async("nodebuffer"),
        );
        const restoredXml =
            kind === "docx"
                ? await restoredDocument.file("word/document.xml")!.async("string")
                : (
                      await Promise.all(
                          Object.values(restoredDocument.files)
                              .filter((file) => file.name.endsWith(".xml"))
                              .map((file) => file.async("string")),
                      )
                  ).join(" ");
        const restoredText = restoredXml.replace(/&#(\d+);/g, (_, number) =>
            String.fromCodePoint(Number(number)),
        );
        expect(restoredText).toContain("Иванов");
        expect(restoredText).toContain("Тестовая Компания");
        const bundle = await JSZip.loadAsync(downloaded[2]);
        expect(Object.keys(bundle.files).some((n) => n.endsWith(".yaml"))).toBe(true);
        await page.setViewportSize({ width: 390, height: 844 });
        await noOverflow(page);
        await shot(page, `secret-${kind}-result-390`);
    });
