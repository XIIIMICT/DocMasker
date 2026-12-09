import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { temporaryAccessEnabled } from "../access-mode";
import { createSessionToken, createTemporaryAccessToken, verifySessionToken } from "../telegram";

const names = [
    "AUTH_ACCESS_MODE",
    "AUTH_APP_ORIGIN",
    "AUTH_SESSION_SECRET",
    "AUTH_BRIDGE_SECRET",
    "BACKEND_INTERNAL_URL",
] as const;
const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));
const originalFetch = globalThis.fetch;
beforeEach(() => {
    globalThis.fetch = (async () =>
        Response.json({
            session_id: "00000000-0000-4000-8000-000000000001",
            expires_at: Math.floor(Date.now() / 1000) + 3600,
        })) as unknown as typeof fetch;
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const name of names) {
        if (original[name] === undefined) delete process.env[name];
        else process.env[name] = original[name];
    }
});

function configure(mode?: string) {
    if (mode === undefined) delete process.env.AUTH_ACCESS_MODE;
    else process.env.AUTH_ACCESS_MODE = mode;
    process.env.AUTH_APP_ORIGIN = "https://example.test";
    process.env.AUTH_SESSION_SECRET = "synthetic-test-secret-at-least-thirty-two-characters";
    process.env.AUTH_BRIDGE_SECRET = "synthetic-backend-bridge-test-only";
    process.env.BACKEND_INTERNAL_URL = "http://backend.test";
}

describe("reversible temporary entry", () => {
    test("defaults to Telegram and refuses temporary entry", async () => {
        configure();
        expect(temporaryAccessEnabled()).toBe(false);
        await expect(createTemporaryAccessToken()).rejects.toThrow("disabled");
    });
    test("permits temporary visitors without a Telegram identity", async () => {
        configure("temporary");
        expect(await verifySessionToken(await createTemporaryAccessToken())).toBe(true);
    });
    test("returning to Telegram invalidates all temporary sessions", async () => {
        configure("temporary");
        const visitor = await createTemporaryAccessToken();
        configure("telegram");
        expect(await verifySessionToken(visitor)).toBe(false);
        const telegram = await createSessionToken("9999999999");
        expect(await verifySessionToken(telegram)).toBe(true);
        configure("temporary");
        expect(await verifySessionToken(telegram)).toBe(false);
    });
    test("invalid modes remain closed and modified tokens are rejected", async () => {
        configure("temporay");
        expect(temporaryAccessEnabled()).toBe(false);
        expect(await verifySessionToken("modified.invalid.token")).toBe(false);
    });
});
