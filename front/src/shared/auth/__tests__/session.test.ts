import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";

import { GET as login } from "@/app/api/auth/login/route";
import { GET as logout } from "@/app/api/auth/logout/route";
import { buildIdentityHeaders } from "@/shared/auth/identity-headers";
import { allowAuthRequest, resetAuthRateLimitsForTests } from "@/shared/auth/rate-limit";
import {
    decodeSession,
    encodeSession,
    getAuthConfig,
    safeReturnTo,
    sessionFromRequest,
    type AuthSession,
} from "@/shared/auth/session";

process.env.AUTH_APP_ORIGIN = "http://127.0.0.1:5001";
process.env.AUTH_SECRET = "synthetic-test-secret-with-more-than-32-bytes";
process.env.AUTH_KEYCLOAK_PUBLIC_ISSUER = "http://127.0.0.1:8080/realms/docmasker";
process.env.AUTH_KEYCLOAK_INTERNAL_ISSUER = "http://keycloak:8080/realms/docmasker";
process.env.AUTH_KEYCLOAK_TOKEN_ISSUER = "http://127.0.0.1:8080/realms/docmasker";
process.env.AUTH_KEYCLOAK_CLIENT_ID = "DocMasker";
process.env.AUTH_KEYCLOAK_CLIENT_SECRET = "synthetic-client-secret";
process.env.AUTH_TRUSTED_PROXY_COUNT = "0";

const session: AuthSession = {
    sub: "synthetic-subject",
    email: "test-user@docmasker.example",
    name: "Test User",
    preferred_username: "test-user",
    issuer: "http://127.0.0.1:8080/realms/docmasker",
    expiresAt: Date.now() + 60_000,
    given_name: "Test",
    family_name: "User",
    email_verified: true,
};

describe("DocMasker OIDC session", () => {
    test("signed session round-trips and rejects expired or tampered values", () => {
        const encoded = encodeSession(session);
        expect(decodeSession(encoded)).toEqual(session);
        expect(decodeSession(encoded + "=")).toBeNull();
        const replacement = encoded.endsWith("x") ? "y" : "x";
        expect(decodeSession(`${encoded.slice(0, -1)}${replacement}`)).toBeNull();
        expect(decodeSession(encodeSession({ ...session, expiresAt: Date.now() - 1 }))).toBeNull();
    });

    test("session cookie can be read from an incoming Next route request", () => {
        const value = encodeSession(session);
        const request = new Request("http://127.0.0.1:5001/api/mask", {
            headers: { Cookie: `other=1; dm_session=${value}` },
        });
        expect(sessionFromRequest(request)).toEqual(session);
    });

    test("identity headers are HMAC signed and include profile claims", () => {
        const headers = buildIdentityHeaders(session);
        const timestamp = headers.get("X-DocMasker-Identity-Timestamp");
        const signature = headers.get("X-DocMasker-Identity-Signature");
        const values = [
            session.email,
            session.name,
            session.sub,
            session.issuer,
            session.preferred_username,
            session.given_name,
            session.family_name,
            String(session.email_verified),
        ];
        const expected = createHmac("sha256", process.env.AUTH_SECRET ?? "")
            .update([timestamp, ...values].join("\n"))
            .digest("hex");
        expect(headers.get("X-DocMasker-User-Email")).toBe(encodeURIComponent(session.email));
        expect(signature).toBe(expected);
    });

    test("login uses public issuer, PKCE S256 and a safe return path", async () => {
        const response = await login(
            new Request("http://127.0.0.1:5001/api/auth/login?return_to=%2Fdocuments%3Ftab%3D1"),
        );
        const location = new URL(response.headers.get("Location") ?? "");
        const config = getAuthConfig();

        expect(response.status).toBe(307);
        expect(location.origin).toBe(config.publicIssuer.replace("/realms/docmasker", ""));
        expect(location.searchParams.get("redirect_uri")).toBe(
            "http://127.0.0.1:5001/api/auth/callback",
        );
        expect(location.searchParams.get("code_challenge_method")).toBe("S256");
        expect(location.searchParams.get("scope")).toBe("openid profile email");
        expect(response.headers.get("set-cookie")).toContain("dm_auth_return_to=");
        expect(safeReturnTo("//evil.example/path")).toBeUndefined();
        expect(safeReturnTo("/allowed/..//other.example/path")).toBeUndefined();
        expect(safeReturnTo("/allowed/%2e%2e//other.example/path")).toBeUndefined();
        expect(safeReturnTo("/?tab=one&tab=two")).toBe("/?tab=one&tab=two");
        expect(safeReturnTo("https://evil.example/path")).toBeUndefined();
    });

    test("logout clears the session cookie and returns to a public signed-out page", async () => {
        const response = await logout(new Request("http://127.0.0.1:5001/api/auth/logout"));
        expect(response.status).toBe(307);
        expect(response.headers.get("Location")).toBe("http://127.0.0.1:5001/signed-out");
        expect(response.headers.get("set-cookie")).toContain("dm_session=");
        expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    });

    test("auth limits separate routes and ignore untrusted forwarding headers", () => {
        resetAuthRateLimitsForTests();
        process.env.AUTH_RATE_LIMIT_MAX = "1";
        function authRequest(route: string, forwarded: string) {
            return new Request(`http://127.0.0.1:5001/api/auth/${route}`, {
                headers: { "X-Forwarded-For": forwarded },
            });
        }
        try {
            expect(allowAuthRequest(authRequest("login", "192.0.2.1"))).toBe(true);
            expect(allowAuthRequest(authRequest("login?next=1", "192.0.2.2"))).toBe(false);
            expect(allowAuthRequest(authRequest("callback", "192.0.2.1"))).toBe(true);
            const profile = authRequest("profile", "192.0.2.1");
            expect(allowAuthRequest(profile, "first")).toBe(true);
            expect(allowAuthRequest(profile, "first")).toBe(false);
            expect(allowAuthRequest(profile, "second")).toBe(true);

            process.env.AUTH_TRUSTED_PROXY_COUNT = "2";
            expect(allowAuthRequest(authRequest("login", "192.0.2.1, 192.0.2.9"))).toBe(true);
            expect(allowAuthRequest(authRequest("login", "192.0.2.8, 192.0.2.1, 192.0.2.9"))).toBe(
                false,
            );
            expect(allowAuthRequest(authRequest("login", "192.0.2.2, 192.0.2.9"))).toBe(true);
            expect(allowAuthRequest(authRequest("login", "192.0.2.2"))).toBe(false);
        } finally {
            delete process.env.AUTH_RATE_LIMIT_MAX;
            process.env.AUTH_TRUSTED_PROXY_COUNT = "0";
            resetAuthRateLimitsForTests();
        }
    });
});
