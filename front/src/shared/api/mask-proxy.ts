import { postToBackend } from "@/shared/api/proxy";

/**
 * Preserve the backend's correlation id and no-store policy on a proxied JSON
 * response; masked/restored text and keys must not be cached by the browser.
 */
function passJsonHeaders(response: Response): Headers {
    const headers = new Headers({
        "Content-Type": response.headers.get("Content-Type") ?? "application/json",
        "Cache-Control": response.headers.get("Cache-Control") ?? "no-store",
        Pragma: response.headers.get("Pragma") ?? "no-cache",
    });
    const requestId = response.headers.get("X-Request-ID");
    if (requestId) headers.set("X-Request-ID", requestId);
    // Explicit backpressure: a typed queue_full 429 arrives with Retry-After.
    const retryAfter = response.headers.get("Retry-After");
    if (retryAfter) headers.set("Retry-After", retryAfter);
    return headers;
}

/**
 * Forward a text unmask request to the backend (server-side, no CORS).
 * Used by the Next.js API route `/api/unmask`. The response body is streamed
 * through (no full arrayBuffer copy) so large payloads are not buffered twice.
 */
export async function proxyUnmaskRequest(
    text: string,
    keys: string,
    signal?: AbortSignal,
    request?: Request,
    processingProfile?: unknown,
): Promise<Response> {
    const response = await postToBackend(
        "/api/unmask",
        {
            method: "POST",
            headers: { "Content-Type": "application/json; charset=utf-8" },
            body: JSON.stringify({ text, keys, processing_profile: processingProfile }),
        },
        "unmask",
        signal,
        request,
    );

    return new Response(response.body, {
        headers: passJsonHeaders(response),
        status: response.status,
    });
}

/**
 * Forward a mask request to the backend (server-side, no CORS).
 * Used by the Next.js API route `/api/mask`. Returns the backend's HTTP
 * response verbatim (status + streamed body).
 */
export async function proxyMaskRequest(
    text: string,
    signal?: AbortSignal,
    request?: Request,
    profileSnapshot?: unknown,
    processingProfile?: unknown,
): Promise<Response> {
    const response = await postToBackend(
        "/api/mask",
        {
            method: "POST",
            headers: { "Content-Type": "application/json; charset=utf-8" },
            body: JSON.stringify({
                text,
                profile_snapshot: profileSnapshot,
                processing_profile: processingProfile,
            }),
        },
        "mask",
        signal,
        request,
    );

    return new Response(response.body, {
        headers: passJsonHeaders(response),
        status: response.status,
    });
}
