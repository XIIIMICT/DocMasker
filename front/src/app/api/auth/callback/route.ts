import { randomUUID } from "node:crypto";

import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { buildIdentityHeaders } from "@/shared/auth/identity-headers";
import { allowAuthRequest } from "@/shared/auth/rate-limit";
import {
    AUTH_NONCE_COOKIE,
    AUTH_RETURN_TO_COOKIE,
    AUTH_STATE_COOKIE,
    AUTH_VERIFIER_COOKIE,
    clearCookieOptions,
    encodeSession,
    getAuthConfig,
    safeReturnTo,
    sessionCookieOptions,
    sessionMaxAgeSeconds,
    SESSION_COOKIE,
    type AuthSession,
} from "@/shared/auth/session";
import { getBackendInternalUrl } from "@/shared/config";
import { isThemePreference, type ThemePreference } from "@/shared/theme-preference";

export const dynamic = "force-dynamic";

type TokenResponse = { access_token?: unknown; id_token?: unknown };
type UserInfo = Record<string, unknown>;

const jwksByUrl = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export async function GET(request: Request) {
    const config = getAuthConfig();
    if (!allowAuthRequest(request))
        return failure(
            429,
            "too_many_requests",
            "Слишком много запросов. Попробуйте позже.",
            config,
        );

    const url = new URL(request.url);
    const values = await cookies();
    const state = url.searchParams.get("state");
    const code = url.searchParams.get("code");
    const expectedState = values.get(AUTH_STATE_COOKIE)?.value;
    const verifier = values.get(AUTH_VERIFIER_COOKIE)?.value;
    const nonce = values.get(AUTH_NONCE_COOKIE)?.value;
    try {
        if (
            url.searchParams.has("error") ||
            !code ||
            !state ||
            !expectedState ||
            state !== expectedState ||
            !verifier ||
            !nonce
        ) {
            return failure(
                400,
                "authentication_failed",
                "Не удалось подтвердить вход через Keycloak.",
                config,
            );
        }

        const redirectUri = `${config.appOrigin}/api/auth/callback`;
        const tokens = await exchangeCode(config, code, verifier, redirectUri);
        if (typeof tokens.id_token !== "string" || typeof tokens.access_token !== "string") {
            return failure(401, "authentication_failed", "Keycloak не подтвердил вход.", config);
        }
        const payload = await verifyIdToken(config, tokens.id_token, nonce);
        const userInfo = await readUserInfo(config, tokens.access_token);
        if (typeof userInfo.sub !== "string" || userInfo.sub !== payload.sub) {
            return failure(
                401,
                "authentication_failed",
                "Не удалось подтвердить пользователя.",
                config,
            );
        }

        const session = sessionFromClaims(config.tokenIssuer, payload, userInfo);
        if (!session)
            return failure(
                401,
                "authentication_failed",
                "В профиле Keycloak отсутствует email.",
                config,
            );
        const theme = await registerUser(session, config.appOrigin);
        if (theme === null)
            return failure(
                503,
                "identity_unavailable",
                "Не удалось сохранить профиль пользователя.",
                config,
            );

        const authenticatedSession: AuthSession = { ...session, theme };
        const returnTo = safeReturnTo(values.get(AUTH_RETURN_TO_COOKIE)?.value) ?? "/";
        const response = NextResponse.redirect(new URL(returnTo, config.appOrigin));
        response.headers.set("Cache-Control", "no-store");
        response.headers.set("Pragma", "no-cache");
        const clear = clearCookieOptions(config);
        clearAuthCookies(response, clear);
        response.cookies.set(
            SESSION_COOKIE,
            encodeSession(authenticatedSession),
            sessionCookieOptions(config, sessionMaxAgeSeconds()),
        );
        return response;
    } catch {
        return failure(
            401,
            "authentication_failed",
            "Не удалось завершить вход. Повторите попытку.",
            config,
        );
    }
}

async function exchangeCode(
    config: ReturnType<typeof getAuthConfig>,
    code: string,
    verifier: string,
    redirectUri: string,
): Promise<TokenResponse> {
    const body = new URLSearchParams({
        client_id: config.clientId,
        code,
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
    });
    const headers = new Headers({ "Content-Type": "application/x-www-form-urlencoded" });
    if (config.tokenEndpointAuthMethod === "client_secret_basic") {
        headers.set(
            "Authorization",
            `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`, "utf8").toString("base64")}`,
        );
    } else {
        body.set("client_secret", config.clientSecret);
    }
    const response = await fetch(`${config.internalIssuer}/protocol/openid-connect/token`, {
        method: "POST",
        headers,
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("token_exchange_failed");
    return (await response.json()) as TokenResponse;
}

async function verifyIdToken(
    config: ReturnType<typeof getAuthConfig>,
    token: string,
    expectedNonce: string,
): Promise<JWTPayload> {
    const jwksUrl = `${config.internalIssuer}/protocol/openid-connect/certs`;
    let jwks = jwksByUrl.get(jwksUrl);
    if (!jwks) {
        jwks = createRemoteJWKSet(new URL(jwksUrl));
        jwksByUrl.set(jwksUrl, jwks);
    }
    const { payload } = await jwtVerify(token, jwks, {
        algorithms: config.signingAlgorithms,
        audience: config.clientId,
        issuer: config.tokenIssuer,
    });
    if (
        typeof payload.sub !== "string" ||
        payload.sub.length === 0 ||
        typeof payload.exp !== "number" ||
        payload.nonce !== expectedNonce
    ) {
        throw new Error("invalid_id_token");
    }
    return payload;
}

async function readUserInfo(
    config: ReturnType<typeof getAuthConfig>,
    accessToken: string,
): Promise<UserInfo> {
    const response = await fetch(`${config.internalIssuer}/protocol/openid-connect/userinfo`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("userinfo_failed");
    const value: unknown = await response.json();
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("invalid_userinfo");
    return value as UserInfo;
}

function sessionFromClaims(
    issuer: string,
    token: JWTPayload,
    userInfo: UserInfo,
): AuthSession | null {
    const claim = (name: string): string | undefined => {
        const value = userInfo[name] ?? token[name];
        return typeof value === "string" && value.trim() ? value.trim() : undefined;
    };
    const email = claim("email")?.toLowerCase();
    const sub = typeof token.sub === "string" ? token.sub : "";
    const preferred = claim("preferred_username") ?? email;
    if (!email || !sub || !preferred) return null;
    const given = claim("given_name");
    const family = claim("family_name");
    const name = claim("name") ?? ([given, family].filter(Boolean).join(" ") || preferred);
    const verified = userInfo.email_verified ?? token.email_verified;
    return {
        sub,
        email,
        name,
        preferred_username: preferred,
        issuer,
        expiresAt: Date.now() + sessionMaxAgeSeconds() * 1000,
        ...(given ? { given_name: given } : {}),
        ...(family ? { family_name: family } : {}),
        ...(typeof verified === "boolean" ? { email_verified: verified } : {}),
    };
}

async function registerUser(session: AuthSession, origin: string): Promise<ThemePreference | null> {
    try {
        const response = await fetch(new URL("/api/auth/session", getBackendInternalUrl()), {
            method: "POST",
            headers: {
                ...Object.fromEntries(buildIdentityHeaders(session)),
                Origin: origin,
            },
            cache: "no-store",
            signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) return null;
        const profile: unknown = await response.json().catch(() => null);
        if (
            !profile ||
            typeof profile !== "object" ||
            !("theme" in profile) ||
            !isThemePreference(profile.theme)
        ) {
            return null;
        }
        return profile.theme;
    } catch {
        return null;
    }
}

function failure(
    status: number,
    code: string,
    detail: string,
    config: ReturnType<typeof getAuthConfig>,
): Response {
    const requestId = randomUUID();
    const response = NextResponse.json(
        { code, detail, request_id: requestId },
        {
            status,
            headers: {
                "Cache-Control": "no-store",
                Pragma: "no-cache",
                "X-Request-ID": requestId,
            },
        },
    );
    const clear = clearCookieOptions(config);
    clearAuthCookies(response, clear);
    return response;
}

function clearAuthCookies(
    response: NextResponse,
    options: ReturnType<typeof clearCookieOptions>,
): void {
    for (const name of [
        AUTH_STATE_COOKIE,
        AUTH_VERIFIER_COOKIE,
        AUTH_NONCE_COOKIE,
        AUTH_RETURN_TO_COOKIE,
    ]) {
        response.cookies.set(name, "", options);
    }
}
