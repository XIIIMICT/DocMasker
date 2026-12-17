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
        expect(decodeSession(`${encoded.slice(0, -1)}x`)).toBeNull();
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
        expect(safeReturnTo("https://evil.example/path")).toBeUndefined();
    });

    test("logout clears the session cookie and returns to a public signed-out page", async () => {
        const response = await logout(new Request("http://127.0.0.1:5001/api/auth/logout"));
        expect(response.status).toBe(307);
        expect(response.headers.get("Location")).toBe("http://127.0.0.1:5001/signed-out");
        expect(response.headers.get("set-cookie")).toContain("dm_session=");
        expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    });

    test("auth routes apply a per-client request limit", () => {
        resetAuthRateLimitsForTests();
        process.env.AUTH_RATE_LIMIT_MAX = "1";
        const request = new Request("http://127.0.0.1:5001/api/auth/login");
        expect(allowAuthRequest(request)).toBe(true);
        expect(allowAuthRequest(request)).toBe(false);
        delete process.env.AUTH_RATE_LIMIT_MAX;
        resetAuthRateLimitsForTests();
    });
});
