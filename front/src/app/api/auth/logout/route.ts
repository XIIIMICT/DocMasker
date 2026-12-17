import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { allowAuthRequest } from "@/shared/auth/rate-limit";
import {
    AUTH_NONCE_COOKIE,
    AUTH_RETURN_TO_COOKIE,
    AUTH_STATE_COOKIE,
    AUTH_VERIFIER_COOKIE,
    clearCookieOptions,
    getSessionConfig,
    SESSION_COOKIE,
} from "@/shared/auth/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
    if (!allowAuthRequest(request)) {
        const requestId = randomUUID();
        return Response.json(
            {
                code: "too_many_requests",
                detail: "Слишком много запросов. Попробуйте позже.",
                request_id: requestId,
            },
            {
                status: 429,
                headers: {
                    "Cache-Control": "no-store",
                    Pragma: "no-cache",
                    "X-Request-ID": requestId,
                },
            },
        );
    }
    const config = getSessionConfig();
    const response = NextResponse.redirect(new URL("/signed-out", config.appOrigin));
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Pragma", "no-cache");
    const options = clearCookieOptions(config);
    for (const name of [
        SESSION_COOKIE,
        AUTH_STATE_COOKIE,
        AUTH_NONCE_COOKIE,
        AUTH_VERIFIER_COOKIE,
        AUTH_RETURN_TO_COOKIE,
    ]) {
        response.cookies.set(name, "", options);
    }
    return response;
}
