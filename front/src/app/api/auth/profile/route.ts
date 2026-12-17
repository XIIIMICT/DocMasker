import { NextResponse } from "next/server";

import { postToBackend, proxyError, requireProxySession } from "@/shared/api/proxy";
import { allowAuthRequest } from "@/shared/auth/rate-limit";
import {
    getSessionConfig,
    sessionCookieOptions,
    sessionFromRequest,
    SESSION_COOKIE,
    encodeSession,
} from "@/shared/auth/session";
import { isThemePreference } from "@/shared/theme-preference";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request): Promise<Response> {
    const unauthorized = requireProxySession(request);
    if (unauthorized) return unauthorized;

    const session = sessionFromRequest(request);
    if (!session) return proxyError(401, "unauthorized", "Войдите в систему, чтобы продолжить.");
    if (!allowAuthRequest(request, session.sub))
        return proxyError(429, "too_many_requests", "Слишком много запросов. Попробуйте позже.");

    const payload: unknown = await request.json().catch(() => null);
    if (
        !payload ||
        typeof payload !== "object" ||
        Object.keys(payload).length !== 1 ||
        !("theme" in payload) ||
        !isThemePreference(payload.theme)
    ) {
        return proxyError(422, "validation_error", "Выберите допустимую тему оформления.");
    }

    let upstream: Response;
    try {
        upstream = await postToBackend(
            "/api/auth/profile",
            {
                method: "PATCH",
                headers: { "Content-Type": "application/json; charset=utf-8" },
                body: JSON.stringify({ theme: payload.theme }),
            },
            "mask",
            request.signal,
            request,
        );
    } catch {
        return proxyError(503, "profile_unavailable", "Не удалось сохранить настройки профиля.");
    }

    const headers = new Headers({
        "Cache-Control": upstream.headers.get("Cache-Control") ?? "no-store",
        "Content-Type": upstream.headers.get("Content-Type") ?? "application/json",
        Pragma: upstream.headers.get("Pragma") ?? "no-cache",
    });
    const requestId = upstream.headers.get("X-Request-ID");
    if (requestId) headers.set("X-Request-ID", requestId);

    if (!upstream.ok) {
        return new Response(upstream.body, { headers, status: upstream.status });
    }

    const profile: unknown = await upstream.json().catch(() => null);
    if (
        !profile ||
        typeof profile !== "object" ||
        !("theme" in profile) ||
        !isThemePreference(profile.theme)
    ) {
        return proxyError(502, "profile_unavailable", "Не удалось сохранить настройки профиля.");
    }

    const response = NextResponse.json(
        { theme: profile.theme },
        { headers, status: upstream.status },
    );
    response.cookies.set(
        SESSION_COOKIE,
        encodeSession({ ...session, theme: profile.theme }),
        sessionCookieOptions(
            getSessionConfig(),
            Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000)),
        ),
    );
    return response;
}
