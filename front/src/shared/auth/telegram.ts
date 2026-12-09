import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";

import { getBackendInternalUrl } from "@/shared/config";

import { temporaryAccessEnabled } from "./access-mode";

const TELEGRAM_ISSUER = "https://oauth.telegram.org";
const TELEGRAM_AUTHORIZATION_URL = `${TELEGRAM_ISSUER}/auth`;
const TELEGRAM_TOKEN_URL = `${TELEGRAM_ISSUER}/token`;
const TELEGRAM_JWKS = createRemoteJWKSet(new URL(`${TELEGRAM_ISSUER}/.well-known/jwks.json`));
const SESSION_COOKIE = "docmasker_session";
const FLOW_COOKIE_PREFIX = "docmasker_oidc_";
const SESSION_TTL_SECONDS = 8 * 60 * 60;

export type TelegramFlow = {
    state: string;
    nonce: string;
    verifier: string;
    authorizationUrl: string;
};

function required(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`Missing ${name}`);
    return value;
}

function sessionKey(): Uint8Array {
    const secret = required("AUTH_SESSION_SECRET");
    if (secret.length < 32) throw new Error("Invalid AUTH_SESSION_SECRET");
    return new TextEncoder().encode(secret);
}

export function appOrigin(): string {
    const origin = new URL(required("AUTH_APP_ORIGIN"));
    if (
        origin.pathname !== "/" ||
        origin.search ||
        origin.hash ||
        origin.username ||
        origin.password
    ) {
        throw new Error("Invalid AUTH_APP_ORIGIN");
    }
    if (origin.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(origin.hostname)) {
        throw new Error("AUTH_APP_ORIGIN must use HTTPS");
    }
    return origin.origin;
}

export function callbackUrl(): string {
    return new URL("/auth/telegram/callback", appOrigin()).toString();
}

export function sessionCookieName(): string {
    return SESSION_COOKIE;
}

export function flowCookieNames() {
    return {
        state: `${FLOW_COOKIE_PREFIX}state`,
        nonce: `${FLOW_COOKIE_PREFIX}nonce`,
        verifier: `${FLOW_COOKIE_PREFIX}verifier`,
    } as const;
}

export function createTelegramFlow(): TelegramFlow {
    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const url = new URL(TELEGRAM_AUTHORIZATION_URL);
    url.search = new URLSearchParams({
        client_id: required("TELEGRAM_CLIENT_ID"),
        redirect_uri: callbackUrl(),
        response_type: "code",
        scope: "openid profile",
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: "S256",
    }).toString();
    return { state, nonce, verifier, authorizationUrl: url.toString() };
}

export async function exchangeTelegramCode(
    code: string,
    verifier: string,
    nonce: string,
): Promise<TelegramIdentity> {
    const clientId = required("TELEGRAM_CLIENT_ID");
    const clientSecret = required("TELEGRAM_CLIENT_SECRET");
    const response = await fetch(TELEGRAM_TOKEN_URL, {
        method: "POST",
        headers: {
            Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
        },
        body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: callbackUrl(),
            client_id: clientId,
            code_verifier: verifier,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Telegram token exchange failed");
    const tokenResponse = (await response.json()) as { id_token?: unknown };
    if (typeof tokenResponse.id_token !== "string")
        throw new Error("Telegram token response is invalid");

    const { payload } = await jwtVerify(tokenResponse.id_token, TELEGRAM_JWKS, {
        issuer: TELEGRAM_ISSUER,
        audience: clientId,
        algorithms: ["RS256"],
        clockTolerance: 30,
    });
    if (payload.nonce !== nonce) throw new Error("Telegram nonce is invalid");
    if (typeof payload.sub !== "string" || !/^\d{5,20}$/.test(payload.sub)) {
        throw new Error("Telegram subject is invalid");
    }
    const username =
        typeof payload.preferred_username === "string" ? payload.preferred_username : undefined;
    return { id: payload.sub, username };
}

export type TelegramIdentity = { id: string; username?: string };

/** Verify the signed payload emitted by Telegram Login Widget. */
export function verifyTelegramWidgetPayload(payload: Record<string, unknown>): TelegramIdentity {
    const token = required("TELEGRAM_BOT_TOKEN");
    const hash = typeof payload.hash === "string" ? payload.hash : "";
    const pairs = Object.entries(payload)
        .filter(
            ([key, value]) =>
                key !== "hash" && (typeof value === "string" || typeof value === "number"),
        )
        .map(([key, value]) => `${key}=${String(value)}`)
        .sort()
        .join("\n");
    const secret = createHash("sha256").update(token).digest();
    const expected = createHmac("sha256", secret).update(pairs).digest("hex");
    const left = Buffer.from(hash, "hex");
    const right = Buffer.from(expected, "hex");
    if (!hash || left.length !== right.length || !timingSafeEqual(left, right)) {
        throw new Error("Telegram widget signature is invalid");
    }
    const authDate = Number(payload.auth_date);
    if (!Number.isInteger(authDate) || Math.floor(Date.now() / 1000) - authDate > 86400) {
        throw new Error("Telegram widget payload is expired");
    }
    const id = String(payload.id ?? "");
    if (!/^\d{5,20}$/.test(id)) throw new Error("Telegram widget ID is invalid");
    const username = typeof payload.username === "string" ? payload.username : undefined;
    return { id, username };
}

export type AccessDecision = {
    status: "pending" | "approved" | "rejected";
    request_id: string;
    notify: boolean;
};

async function callAuthBackend<T>(path: string, body: unknown): Promise<T> {
    const bridgeSecret = required("AUTH_BRIDGE_SECRET");
    const response = await fetch(new URL(path, getBackendInternalUrl()), {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-DocMasker-Auth-Bridge": bridgeSecret,
        },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Auth backend request failed");
    return (await response.json()) as T;
}

export async function checkTelegramAccess(identity: TelegramIdentity): Promise<AccessDecision> {
    return callAuthBackend<AccessDecision>("/api/auth/access", { telegram_id: identity.id });
}

export async function applyTelegramDecision(
    requestId: string,
    action: "approve" | "reject",
    adminId: string,
): Promise<{ status: "pending" | "approved" | "rejected" | "missing" }> {
    return callAuthBackend("/api/auth/decision", {
        request_id: requestId,
        action,
        admin_id: adminId,
    });
}

async function createAccessToken(
    provider: "telegram" | "temporary",
    subject: string,
): Promise<string> {
    const session = await callAuthBackend<{ session_id: string; expires_at: number }>(
        "/api/auth/sessions",
        { provider, subject },
    );
    return new SignJWT({ provider })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setIssuer(appOrigin())
        .setAudience("docmasker")
        .setSubject(subject)
        .setJti(session.session_id)
        .setIssuedAt()
        .setExpirationTime(session.expires_at)
        .sign(sessionKey());
}

export async function createSessionToken(telegramId: string): Promise<string> {
    return createAccessToken("telegram", telegramId);
}

export async function createTemporaryAccessToken(): Promise<string> {
    if (!temporaryAccessEnabled()) throw new Error("Temporary access is disabled");
    return createAccessToken("temporary", randomBytes(16).toString("base64url"));
}

export async function sessionIdentity(
    token: string,
): Promise<{ sessionId: string; subject: string } | null> {
    try {
        const { payload } = await jwtVerify(token, sessionKey(), {
            issuer: appOrigin(),
            audience: "docmasker",
            algorithms: ["HS256"],
            clockTolerance: 5,
        });
        const provider = temporaryAccessEnabled() ? "temporary" : "telegram";
        if (
            payload.provider !== provider ||
            !payload.sub ||
            !payload.jti ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
                payload.jti,
            )
        )
            return null;
        return { sessionId: payload.jti, subject: payload.sub };
    } catch {
        return null;
    }
}

export async function verifySessionToken(token: string): Promise<boolean> {
    return (await sessionIdentity(token)) !== null;
}

export async function revokeSessionToken(token: string): Promise<void> {
    const session = await sessionIdentity(token);
    if (session)
        await callAuthBackend("/api/auth/sessions/revoke", { session_id: session.sessionId });
}

export const sessionMaxAge = SESSION_TTL_SECONDS;
