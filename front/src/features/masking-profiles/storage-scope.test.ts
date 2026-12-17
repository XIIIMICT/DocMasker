import { afterEach, expect, test } from "bun:test";

import { encodeSession, SESSION_COOKIE, type AuthSession } from "@/shared/auth/session";

import { preferencesScope } from "./storage-scope";

const originalOrigin = process.env.AUTH_APP_ORIGIN;
const originalSecret = process.env.AUTH_SECRET;

afterEach(() => {
    if (originalOrigin === undefined) delete process.env.AUTH_APP_ORIGIN;
    else process.env.AUTH_APP_ORIGIN = originalOrigin;
    if (originalSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = originalSecret;
});

function requestFor(sub: string): Request {
    const session: AuthSession = {
        sub,
        email: `${sub}@example.test`,
        name: sub,
        preferred_username: sub,
        issuer: "https://identity.example.test/realms/docmasker",
        expiresAt: Date.now() + 60_000,
    };
    return new Request("https://app.example.test/api/masking-profiles", {
        headers: { cookie: `${SESSION_COOKIE}=${encodeSession(session)}` },
    });
}

test("preference storage scopes isolate verified users without exposing identity", () => {
    process.env.AUTH_APP_ORIGIN = "https://app.example.test";
    process.env.AUTH_SECRET = "synthetic-session-test-secret-with-32-bytes-minimum";

    const first = preferencesScope(requestFor("user-1"));
    const second = preferencesScope(requestFor("user-2"));

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).not.toBe(second);
    expect(first).not.toContain("user-1");
});

test("missing and invalid sessions never receive a shared preference scope", () => {
    expect(preferencesScope(new Request("https://app.example.test"))).toBeNull();
    expect(
        preferencesScope(
            new Request("https://app.example.test", {
                headers: { cookie: `${SESSION_COOKIE}=invalid.token` },
            }),
        ),
    ).toBeNull();
});
