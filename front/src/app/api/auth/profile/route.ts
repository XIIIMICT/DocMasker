import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { postToBackend, requireProxySession } from "@/shared/api/proxy";
import {
    getSessionConfig,
    sessionCookieOptions,
    sessionFromRequest,
    sessionMaxAgeSeconds,
    SESSION_COOKIE,
    encodeSession,
} from "@/shared/auth/session";
import { isThemePreference } from "@/shared/theme-preference";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request): Promise<Response> {
    const unauthorized = requireProxySession(request);
    if (unauthorized) return unauthorized;

    const session = sessionFromRequest(request);
    if (!session) return failure(401, "unauthorized", "Войдите в систему, чтобы продолжить.");

    const payload: unknown = await request.json().catch(() => null);
    if (
        !payload ||
        typeof payload !== "object" ||
        !("theme" in payload) ||
        !isThemePreference(payload.theme)
    ) {
        return failure(422, "validation_error", "Выберите допустимую тему оформления.");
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
        return failure(503, "profile_unavailable", "Не удалось сохранить настройки профиля.");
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
        return failure(502, "profile_unavailable", "Не удалось сохранить настройки профиля.");
    }

    const response = NextResponse.json(
        { theme: profile.theme },
        { headers, status: upstream.status },
    );
    response.cookies.set(
        SESSION_COOKIE,
        encodeSession({ ...session, theme: profile.theme }),
        sessionCookieOptions(getSessionConfig(), sessionMaxAgeSeconds()),
    );
    return response;
}

function failure(status: number, code: string, detail: string): Response {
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
