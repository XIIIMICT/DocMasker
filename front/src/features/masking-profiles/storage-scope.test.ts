import { afterEach, beforeEach, expect, test } from "bun:test";

import { SignJWT } from "jose";

import { createSessionToken, createTemporaryAccessToken } from "@/shared/auth/telegram";

import { preferencesScope } from "./storage-scope";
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
    process.env.AUTH_BRIDGE_SECRET = "synthetic-session-test-bridge-32-characters";
    process.env.BACKEND_INTERNAL_URL = "http://backend.test";
    globalThis.fetch = (async () =>
        Response.json({
            session_id: crypto.randomUUID(),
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
function configure(mode: string) {
    process.env.AUTH_ACCESS_MODE = mode;
    process.env.AUTH_APP_ORIGIN = "https://example.test";
    process.env.AUTH_SESSION_SECRET = "synthetic-test-secret-at-least-thirty-two-characters";
}
test("browser preference scopes isolate authenticated users without exposing identity", async () => {
    configure("telegram");
    const first = await preferencesScope(await createSessionToken("999000001"));
    const second = await preferencesScope(await createSessionToken("999000002"));
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).not.toBe(second);
    expect(first).not.toContain("999000001");
    const renewed = await new SignJWT({ provider: "telegram" })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject("999000001")
        .setJti(crypto.randomUUID())
        .setIssuer("https://example.test")
        .setAudience("docmasker")
        .setIssuedAt(Math.floor(Date.now() / 1000) - 10)
        .setExpirationTime("1h")
        .sign(new TextEncoder().encode(process.env.AUTH_SESSION_SECRET!));
    expect(await preferencesScope(renewed)).toBe(first);
});
test("temporary visitors are separate and invalid sessions never get a shared fallback", async () => {
    configure("temporary");
    expect(await preferencesScope(await createTemporaryAccessToken())).not.toBe(
        await preferencesScope(await createTemporaryAccessToken()),
    );
    expect(await preferencesScope("invalid.token")).toBeNull();
});
