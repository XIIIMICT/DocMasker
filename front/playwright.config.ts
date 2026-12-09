import { defineConfig, devices } from "@playwright/test";

const BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5001";

export default defineConfig({
    testDir: "./e2e",
    testIgnore: ["**/probe/**", "**/*-probe*"],
    fullyParallel: false,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,
    workers: 1,
    reporter: [["html", { open: "never" }], ["list"]],
    use: {
        baseURL: BASE_URL,
        storageState: process.env.E2E_PALETTE
            ? {
                  cookies: [],
                  origins: [
                      {
                          origin: BASE_URL,
                          localStorage: [
                              { name: "kashtanka.palette", value: process.env.E2E_PALETTE },
                          ],
                      },
                  ],
              }
            : undefined,
        trace: "on-first-retry",
        screenshot: "only-on-failure",
        video: "retain-on-failure",
        locale: "ru-RU",
    },
    projects: [
        {
            name: "smoke",
            testMatch: /(?:health|smoke|mask)\.spec\.ts/,
            use: { ...devices["Desktop Chrome"] },
        },
        {
            name: "xlsx-review",
            testMatch: /xlsx-review\.spec\.ts/,
            use: { ...devices["Desktop Chrome"] },
        },
    ],
    // Locally: start the stack first (`just dev`/`just prod`), then
    // E2E_BASE_URL=http://127.0.0.1:5001 bun run test:e2e --project=smoke
});
