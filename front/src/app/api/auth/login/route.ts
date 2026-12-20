import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { allowAuthRequest } from "@/shared/auth/rate-limit";
import {
    AUTH_NONCE_COOKIE,
    AUTH_RETURN_TO_COOKIE,
    AUTH_STATE_COOKIE,
    AUTH_VERIFIER_COOKIE,
    getAuthConfig,
    randomBase64Url,
    safeReturnTo,
    transientCookieOptions,
} from "@/shared/auth/session";
import { sha256Base64Url } from "@/shared/auth/session-crypto";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
    const config = getAuthConfig();
    if (!allowAuthRequest(request))
        return authError(429, "too_many_requests", "Слишком много запросов. Попробуйте позже.");

    const state = randomBase64Url();
    const nonce = randomBase64Url();
    const verifier = randomBase64Url(48);
    const returnTo = safeReturnTo(new URL(request.url).searchParams.get("return_to"));
    const redirectUri = `${config.appOrigin}/api/auth/callback`;
    const authorizeUrl = new URL(`${config.publicIssuer}/protocol/openid-connect/auth`);
    authorizeUrl.searchParams.set("client_id", config.clientId);
    authorizeUrl.searchParams.set("code_challenge", sha256Base64Url(verifier));
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("nonce", nonce);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("scope", "openid profile email");
    authorizeUrl.searchParams.set("state", state);

    const response = NextResponse.redirect(authorizeUrl);
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Pragma", "no-cache");
    const options = transientCookieOptions(config);
    response.cookies.set(AUTH_STATE_COOKIE, state, options);
    response.cookies.set(AUTH_NONCE_COOKIE, nonce, options);
    response.cookies.set(AUTH_VERIFIER_COOKIE, verifier, options);
    if (returnTo) response.cookies.set(AUTH_RETURN_TO_COOKIE, returnTo, options);
    else response.cookies.set(AUTH_RETURN_TO_COOKIE, "", { ...options, maxAge: 0 });
    return response;
}

function authError(status: number, code: string, detail: string): Response {
    const requestId = randomUUID();
    return Response.json(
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
}
