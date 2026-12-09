import { cookies, headers as incomingHeaders } from "next/headers";

import { timeoutForRoute, type ProxyRoute } from "@/shared/api/timeouts";
import { appOrigin, sessionCookieName, sessionIdentity } from "@/shared/auth/telegram";
import { getBackendInternalUrl } from "@/shared/config";

/** Forward the backend response as a Web Stream (no full arrayBuffer copy). */
export function passThrough(response: Response, forwardedHeaders: string[] = []): Response {
    const headers = new Headers({
        "Content-Type": response.headers.get("Content-Type") ?? "application/octet-stream",
        "Cache-Control": "no-store",
        "Surrogate-Control": "no-store",
        Pragma: "no-cache",
        "X-Content-Type-Options": "nosniff",
    });
    for (const name of forwardedHeaders) {
        if (name.toLowerCase() === "cache-control") continue;
        const value = response.headers.get(name);
        if (value) headers.set(name, value);
    }
    // Keep the backend's request-id / error headers when present.
    const requestId = response.headers.get("X-Request-ID");
    if (requestId) headers.set("X-Request-ID", requestId);
    return new Response(response.body, { headers, status: response.status });
}

/**
 * POST/GET to the backend with the canonical per-route timeout (§8.4).
 *
 * `init.body` may be a stream (multipart forwarded unchanged); the caller's
 * AbortSignal is forwarded where safe so an aborted client upload does not
 * leave a staged artifact. No globally unbounded timeouts.
 */
export async function postToBackend(
    path: string,
    init: RequestInit,
    route: ProxyRoute = "mask",
    signal?: AbortSignal,
): Promise<Response> {
    const error = (code: string, detail: string, status: number) =>
        Response.json(
            { code, detail, request_id: crypto.randomUUID() },
            { status, headers: { "Cache-Control": "no-store, private" } },
        );
    const token = (await cookies()).get(sessionCookieName())?.value;
    const session = token ? await sessionIdentity(token) : null;
    if (!session) return error("authentication_required", "Сессия истекла. Войдите заново.", 401);
    const method = (init.method ?? "GET").toUpperCase();
    const incoming = await incomingHeaders();
    if (!["GET", "HEAD", "OPTIONS"].includes(method) && incoming.get("origin") !== appOrigin())
        return error("csrf_denied", "Запрос не подтверждён этим приложением.", 403);
    const bridge = process.env.AUTH_BRIDGE_SECRET?.trim();
    if (!bridge) return error("authentication_unavailable", "Проверка сессии недоступна.", 503);
    const authorizedHeaders = new Headers(init.headers);
    authorizedHeaders.set("X-DocMasker-Auth-Bridge", bridge);
    authorizedHeaders.set("X-DocMasker-Session", session.sessionId);
    const targetUrl = new URL(path, getBackendInternalUrl());
    const rawPath = path.split("?", 1)[0];
    if (
        !/^\/api\/[a-z0-9_/-]+$/i.test(rawPath) ||
        rawPath.includes("//") ||
        rawPath.startsWith("/api/auth/") ||
        path.includes("#") ||
        targetUrl.pathname !== rawPath ||
        targetUrl.origin !== new URL(getBackendInternalUrl()).origin
    )
        return error("invalid_backend_route", "Некорректный адрес запроса.", 400);
    const timeout = timeoutForRoute(route);
    const combined = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeout)])
        : AbortSignal.timeout(timeout);
    return fetch(targetUrl, {
        ...init,
        headers: authorizedHeaders,
        ...(init.body instanceof ReadableStream ? { duplex: "half" } : {}),
        cache: "no-store",
        signal: combined,
    });
}
