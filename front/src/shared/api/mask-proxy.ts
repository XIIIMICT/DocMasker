import { passThrough, postToBackend } from "./proxy";

/** Server-only text routes share document authority and finite timeouts. */
export async function proxyMaskRequest(text: string, signal?: AbortSignal): Promise<Response> {
    return passThrough(
        await postToBackend(
            "/api/mask",
            {
                method: "POST",
                headers: { "Content-Type": "application/json; charset=utf-8" },
                body: JSON.stringify({ text }),
            },
            "mask",
            signal,
        ),
    );
}

export async function proxyUnmaskRequest(
    text: string,
    keys: string,
    signal?: AbortSignal,
): Promise<Response> {
    return passThrough(
        await postToBackend(
            "/api/unmask",
            {
                method: "POST",
                headers: { "Content-Type": "application/json; charset=utf-8" },
                body: JSON.stringify({ text, keys }),
            },
            "unmask",
            signal,
        ),
    );
}
