import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { cookies } from "next/headers";

import { isThemePreference, type ThemePreference } from "@/shared/theme-preference";

export const SESSION_COOKIE = "dm_session";
export const AUTH_STATE_COOKIE = "dm_auth_state";
export const AUTH_VERIFIER_COOKIE = "dm_auth_verifier";
export const AUTH_NONCE_COOKIE = "dm_auth_nonce";
export const AUTH_RETURN_TO_COOKIE = "dm_auth_return_to";

export type AuthSession = {
    sub: string;
    email: string;
    name: string;
    preferred_username: string;
    issuer: string;
    expiresAt: number;
    given_name?: string;
    family_name?: string;
    email_verified?: boolean;
    theme?: ThemePreference;
};

export type AuthConfig = {
    appOrigin: string;
    clientId: string;
    clientSecret: string;
    cookieSecure: boolean;
    internalIssuer: string;
    publicIssuer: string;
    secret: string;
    signingAlgorithms: string[];
    tokenEndpointAuthMethod: "client_secret_basic" | "client_secret_post";
    tokenIssuer: string;
};

export type SessionConfig = Pick<AuthConfig, "appOrigin" | "cookieSecure" | "secret">;

export const DEFAULT_SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export async function getSession(): Promise<AuthSession | null> {
    const value = (await cookies()).get(SESSION_COOKIE)?.value;
    return value ? decodeSession(value) : null;
}

export function sessionFromRequest(request: Request): AuthSession | null {
    const cookieHeader = request.headers.get("cookie");
    if (!cookieHeader) return null;
    const cookie = cookieHeader
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
    return cookie ? decodeSession(cookie.slice(SESSION_COOKIE.length + 1)) : null;
}

export function getSessionConfig(): SessionConfig {
    const appOrigin = requiredEnv("AUTH_APP_ORIGIN").replace(/\/$/, "");
    let parsed: URL;
    try {
        parsed = new URL(appOrigin);
    } catch {
        throw new Error("AUTH_APP_ORIGIN must be an absolute HTTP(S) origin.");
    }
    if (
        !["http:", "https:"].includes(parsed.protocol) ||
        parsed.origin !== appOrigin ||
        parsed.username ||
        parsed.password
    ) {
        throw new Error("AUTH_APP_ORIGIN must be an absolute HTTP(S) origin without a path.");
    }
    const secret = requiredEnv("AUTH_SECRET");
    if (Buffer.byteLength(secret, "utf8") < 32) {
        throw new Error("AUTH_SECRET must contain at least 32 bytes.");
    }
    return { appOrigin, cookieSecure: parsed.protocol === "https:", secret };
}

export function getAuthConfig(): AuthConfig {
    const session = getSessionConfig();
    const publicIssuer = issuer(requiredEnv("AUTH_KEYCLOAK_PUBLIC_ISSUER"));
    const tokenEndpointAuthMethod =
        process.env.AUTH_KEYCLOAK_TOKEN_ENDPOINT_AUTH_METHOD ?? "client_secret_basic";
    if (
        tokenEndpointAuthMethod !== "client_secret_basic" &&
        tokenEndpointAuthMethod !== "client_secret_post"
    ) {
        throw new Error("Invalid Keycloak token endpoint authentication method.");
    }
    const signingAlgorithms = (process.env.AUTH_KEYCLOAK_SIGNING_ALGORITHMS ?? "RS256")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
    if (!signingAlgorithms.length || signingAlgorithms.some((value) => value === "none")) {
        throw new Error("Invalid Keycloak signing algorithms.");
    }
    return {
        ...session,
        clientId: requiredEnv("AUTH_KEYCLOAK_CLIENT_ID"),
        clientSecret: requiredEnv("AUTH_KEYCLOAK_CLIENT_SECRET"),
        internalIssuer: issuer(process.env.AUTH_KEYCLOAK_INTERNAL_ISSUER || publicIssuer),
        publicIssuer,
        signingAlgorithms,
        tokenEndpointAuthMethod,
        tokenIssuer: issuer(process.env.AUTH_KEYCLOAK_TOKEN_ISSUER || publicIssuer),
    };
}

export function sessionMaxAgeSeconds(): number {
    const value = Number(
        process.env.AUTH_SESSION_MAX_AGE_SECONDS ?? DEFAULT_SESSION_MAX_AGE_SECONDS,
    );
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new Error("AUTH_SESSION_MAX_AGE_SECONDS must be a positive integer.");
    }
    return value;
}

export function transientCookieOptions(config: SessionConfig) {
    return {
        httpOnly: true,
        maxAge: 10 * 60,
        path: "/",
        sameSite: "lax" as const,
        secure: config.cookieSecure,
    };
}

export function sessionCookieOptions(config: SessionConfig, maxAge: number) {
    return { ...transientCookieOptions(config), maxAge };
}

export function clearCookieOptions(config: SessionConfig) {
    return { ...transientCookieOptions(config), maxAge: 0 };
}

export function encodeSession(session: AuthSession): string {
    const payload = Buffer.from(JSON.stringify(session), "utf8").toString("base64url");
    const signature = createHmac("sha256", getSessionConfig().secret)
        .update(payload)
        .digest("base64url");
    return `${payload}.${signature}`;
}

export function decodeSession(value: string): AuthSession | null {
    const [payload, signature, extra] = value.split(".");
    if (!payload || !signature || extra !== undefined) return null;
    try {
        // Compare the canonical encoding. Permissive base64 decoders ignore padding and spare bits.
        const expected = Buffer.from(
            createHmac("sha256", getSessionConfig().secret).update(payload).digest("base64url"),
        );
        const actual = Buffer.from(signature);
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
        const parsed: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
        if (!isAuthSession(parsed) || parsed.expiresAt <= Date.now()) return null;
        return parsed;
    } catch {
        return null;
    }
}

export function randomBase64Url(byteLength = 32): string {
    return randomBytes(byteLength).toString("base64url");
}

export function safeReturnTo(value: string | null | undefined): string | undefined {
    if (
        !value ||
        !value.startsWith("/") ||
        value.startsWith("//") ||
        value.includes("\\") ||
        /[\r\n]/.test(value)
    ) {
        return undefined;
    }
    try {
        const parsed = new URL(value, "https://docmasker.invalid");
        return parsed.origin === "https://docmasker.invalid" && !parsed.pathname.startsWith("//")
            ? `${parsed.pathname}${parsed.search}${parsed.hash}`
            : undefined;
    } catch {
        return undefined;
    }
}

function isAuthSession(value: unknown): value is AuthSession {
    if (!value || typeof value !== "object") return false;
    const session = value as Record<string, unknown>;
    return (
        typeof session.sub === "string" &&
        session.sub.length > 0 &&
        typeof session.email === "string" &&
        session.email.length > 0 &&
        typeof session.name === "string" &&
        typeof session.preferred_username === "string" &&
        typeof session.issuer === "string" &&
        session.issuer.length > 0 &&
        typeof session.expiresAt === "number" &&
        Number.isFinite(session.expiresAt) &&
        (session.email_verified === undefined || typeof session.email_verified === "boolean") &&
        (session.theme === undefined || isThemePreference(session.theme)) &&
        (session.given_name === undefined || typeof session.given_name === "string") &&
        (session.family_name === undefined || typeof session.family_name === "string")
    );
}

function issuer(value: string): string {
    const normalized = value.replace(/\/+$/, "");
    const parsed = new URL(normalized);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
        throw new Error("Keycloak issuer must be an absolute HTTP(S) URL.");
    }
    return normalized;
}

function requiredEnv(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`${name} is required.`);
    return value;
}
