import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

import { chromium, type FullConfig } from "@playwright/test";

import { loginWithKeycloak } from "./helpers/auth";

export default async function globalSetup(config: FullConfig): Promise<void> {
    const baseURL =
        process.env.E2E_BASE_URL ??
        String(config.projects[0]?.use.baseURL ?? "http://127.0.0.1:5001");
    const authDirectory = resolve(process.cwd(), ".auth");
    await mkdir(authDirectory, { recursive: true });
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ baseURL, locale: "ru-RU" });
        const page = await context.newPage();
        await loginWithKeycloak(page);
        await context.storageState({ path: resolve(authDirectory, "smoke.json") });
        await context.close();
    } finally {
        await browser.close();
    }
}
