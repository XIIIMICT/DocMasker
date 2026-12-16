import { expect, test, type Page } from "@playwright/test";

const origin = process.env.AUTH_APP_ORIGIN;

const syntheticCatalogue = {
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
};

async function showProfiles(page: Page, strict: boolean) {
    await page.route("**/api/office/features", (route) =>
        route.fulfill({
            json: {
                confirmation: true,
                original_recovery: true,
                rtf: true,
                xlsm: true,
                batch: true,
                enhanced: true,
                enhanced_pdf: true,
                strict,
                strict_pdf: strict,
                synthetic_only: true,
            },
        }),
    );
}

async function expectOriginalPortraitColors(group: ReturnType<Page["getByRole"]>) {
    const portraits = group.locator('img[src^="/protection/posters/"]');
    await expect(portraits).toHaveCount(3);
    await expect
        .poll(() =>
            portraits.evaluateAll((images) =>
                images.every(
                    (image) =>
                        getComputedStyle(image).filter === "none" &&
                        getComputedStyle(image.parentElement!, "::after").content === "none",
                ),
            ),
        )
        .toBe(true);
}

async function startFromLogin(page: Page) {
    const closeGuide = page.getByRole("button", { name: "Закрыть инструкцию" });
    await page.addLocatorHandler(closeGuide, async () => {
        await closeGuide.click();
    });
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Профиль защиты" })).toBeVisible();
    const group = page.getByRole("radiogroup", { name: "Профиль информационной безопасности" });
    await expect(group.getByRole("radio")).toHaveCount(3);
    await expect(group.getByRole("radio", { name: "Строгий" })).toHaveAccessibleDescription(
        "Одноразовый обработчик. Пароль для YAML и ZIP обязателен.",
    );
    const portraits = group.locator('img[src^="/protection/posters/"]');
    await expect(portraits).toHaveCount(3);
    await expectOriginalPortraitColors(group);
    await expect
        .poll(() =>
            portraits.evaluateAll((images) =>
                images.every(
                    (image) => image instanceof HTMLImageElement && image.naturalWidth === 360,
                ),
            ),
        )
        .toBe(true);
    await expect
        .poll(() =>
            portraits.evaluateAll((images) =>
                images.every((image) => {
                    const portrait = image.getBoundingClientRect();
                    const text = image
                        .closest("label")
                        ?.querySelector("strong")
                        ?.getBoundingClientRect();
                    return text !== undefined && portrait.width <= 80 && portrait.right < text.left;
                }),
            ),
        )
        .toBe(true);
    await group.getByText("Строгий", { exact: true }).click();
    await expect(group.getByRole("radio", { name: "Строгий" })).toBeChecked();
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await page.waitForURL(new URL("/", origin).href);
}

async function expectOfficeEntry(page: Page, profile: string) {
    await expect(page.getByRole("button", { name: `ИБ · ${profile}`, exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: /Word \/ Excel/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Выбрать файл", exact: true })).toBeVisible();
}

test.describe("security profile entry with HeroUI", () => {
    test.skip(!origin, "AUTH_APP_ORIGIN and temporary entry are needed for this browser scenario");

    test("the profile selected at sign-in is applied before opening the workspace", async ({
        page,
    }) => {
        await showProfiles(page, true);
        await startFromLogin(page);
        await expectOfficeEntry(page, "Строгий");
        await page.getByRole("button", { name: "ИБ · Строгий" }).click();
        const settings = page.getByRole("radiogroup");
        await expect(settings.getByRole("radio")).toHaveCount(3);
        await expect(settings.getByRole("radio", { name: "Строгий" })).toBeChecked();
        await expectOriginalPortraitColors(settings);
        await settings.getByText("Повышенный", { exact: true }).click();
        await expectOfficeEntry(page, "Повышенный");
        await page.locator('input[accept*=".txt"]').setInputFiles({
            name: "synthetic.txt",
            mimeType: "text/plain",
            buffer: Buffer.from("Тестовая строка"),
        });
        await page.getByRole("button", { name: "ИБ · Повышенный" }).click();
        await expect(page.getByText(/Завершите проверку или вернитесь к загрузке/)).toBeVisible();
        await expect(page.getByRole("radiogroup")).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(page.getByText("TXT · Повышенный профиль", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Выйти", exact: true }).click();
        await page.waitForURL(new URL("/login", origin).href);
        await expect(page.getByRole("radio", { name: "Строгий" })).not.toBeChecked();
        await expect(page.getByRole("radio", { name: "Повышенный" })).not.toBeChecked();
    });

    test("an unavailable choice is visible but is never applied as Basic", async ({ page }) => {
        await showProfiles(page, false);
        await startFromLogin(page);
        await expect(
            page.getByRole("heading", { name: "Профиль защиты перед загрузкой" }),
        ).toBeVisible();
        await expect(page.locator("input[type=file]")).toHaveCount(0);
        const group = page.getByRole("radiogroup");
        await expect(group.getByRole("radio", { name: "Строгий" })).toBeDisabled();
        const confirm = page.getByRole("button", { name: "Подтвердить профиль" });
        await expect(confirm).toBeDisabled();
        await group.getByText("Повышенный", { exact: true }).click();
        await confirm.click();
        await expectOfficeEntry(page, "Повышенный");
    });

    test("an interrupted catalogue request can be retried for the same enhanced DOCX", async ({
        page,
    }) => {
        await showProfiles(page, true);
        await startFromLogin(page);
        await page.getByRole("button", { name: "ИБ · Строгий" }).click();
        await page.getByRole("radiogroup").getByText("Повышенный", { exact: true }).click();
        const catalogueUrl = "**/api/masking-profiles?format=docx";
        let catalogueAvailable = false;
        await page.route(catalogueUrl, (route) => {
            if (!catalogueAvailable) return route.abort();
            return route.fulfill({ json: syntheticCatalogue });
        });
        await page
            .locator('input[accept*=".docx"]')
            .setInputFiles("e2e/fixtures/review-attributes.docx");
        const setup = page.getByRole("region", { name: "Профиль маскирования" });
        await expect(setup.getByRole("alert")).toHaveText(
            "Не удалось загрузить профили маскирования.",
            { timeout: 10000 },
        );
        await expect(page.getByText("Загружаем профили…")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Начать анализ" })).toHaveCount(0);
        catalogueAvailable = true;
        await setup.getByRole("button", { name: "Повторить загрузку профилей" }).click();
        await expect(setup.getByRole("alert")).toHaveCount(0);
        await expect(setup.getByRole("button", { name: "Начать анализ" })).toBeEnabled();
        await expect(setup.getByText("review-attributes.docx", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "ИБ · Повышенный" })).toBeVisible();
    });

    test("a brief 502 retries the catalogue without discarding the active file", async ({
        page,
    }) => {
        await showProfiles(page, true);
        await startFromLogin(page);
        await page.getByRole("button", { name: "ИБ · Строгий" }).click();
        await page.getByRole("radiogroup").getByText("Повышенный", { exact: true }).click();
        const catalogueUrl = "**/api/masking-profiles?format=docx";
        let attempts = 0;
        await page.route(catalogueUrl, (route) => {
            attempts++;
            if (attempts === 1) return route.fulfill({ status: 502, body: "Bad Gateway" });
            return route.fulfill({ json: syntheticCatalogue });
        });
        await page
            .locator('input[accept*=".docx"]')
            .setInputFiles("e2e/fixtures/review-attributes.docx");
        const setup = page.getByRole("region", { name: "Профиль маскирования" });
        await expect(setup.getByRole("button", { name: "Начать анализ" })).toBeEnabled();
        expect(attempts).toBe(2);
        await expect(setup.getByRole("alert")).toHaveCount(0);
        await expect(setup.getByText("review-attributes.docx", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "ИБ · Повышенный" })).toBeVisible();
    });
});

test("poster appearance is an optional browser preference", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("kashtanka.palette", "default"));
    await page.goto("/login");
    const toggle = page.getByRole("button", { name: "Плакатная тема" });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveAttribute("data-poster", "on");
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await toggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-poster", "off");
});
