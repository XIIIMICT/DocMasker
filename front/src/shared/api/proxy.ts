import { randomUUID } from "node:crypto";

import { timeoutForRoute, type ProxyRoute } from "@/shared/api/timeouts";
import { buildIdentityHeaders } from "@/shared/auth/identity-headers";
import { getSessionConfig, sessionFromRequest } from "@/shared/auth/session";
import { getBackendInternalUrl } from "@/shared/config";

/** Forward the backend response as a Web Stream (no full arrayBuffer copy). */
export function passThrough(response: Response, forwardedHeaders: string[] = []): Response {
    const headers = new Headers({
        "Content-Type": response.headers.get("Content-Type") ?? "application/octet-stream",
        // Backend `/api/*` responses are uncacheable; keep that policy for
        // status, job and ZIP downloads too (per-route headers still forwarded).
        "Cache-Control": response.headers.get("Cache-Control") ?? "no-store",
        Pragma: response.headers.get("Pragma") ?? "no-cache",
    });
    for (const name of forwardedHeaders) {
        const value = response.headers.get(name);
        if (value) headers.set(name, value);
    }
    // Keep the backend's request-id / error headers when present.
    const requestId = response.headers.get("X-Request-ID");
    if (requestId) headers.set("X-Request-ID", requestId);
    return new Response(response.body, { headers, status: response.status });
}

export function requireProxySession(request: Request): Response | null {
    return sessionFromRequest(request) ? null : unauthorizedResponse();
}

function unauthorizedResponse(): Response {
    const requestId = randomUUID();
    return Response.json(
        {
            code: "unauthorized",
            detail: "Войдите в систему, чтобы продолжить.",
            request_id: requestId,
        },
        {
            status: 401,
            headers: {
                "Cache-Control": "no-store",
                Pragma: "no-cache",
                "X-Request-ID": requestId,
            },
        },
    );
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
    request?: Request,
): Promise<Response> {
    const session = request ? sessionFromRequest(request) : null;
    if (!session) {
        return unauthorizedResponse();
    }
    const targetUrl = new URL(path, getBackendInternalUrl());
    const timeout = timeoutForRoute(route);
    const combined = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeout)])
        : AbortSignal.timeout(timeout);
    const headers = new Headers(init.headers);
    for (const [name, value] of buildIdentityHeaders(session)) headers.set(name, value);
    if (["POST", "PUT", "PATCH", "DELETE"].includes((init.method ?? "GET").toUpperCase())) {
        headers.set("Origin", getSessionConfig().appOrigin);
    }
    return fetch(targetUrl, {
        ...init,
        headers,
        cache: "no-store",
        signal: combined,
    });
}
