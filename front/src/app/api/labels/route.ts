import { passThrough, postToBackend, requireProxySession } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

/** Proxy the canonical label catalogue (GET /api/labels) to the backend. */
export async function GET(request: Request) {
    const unauthorized = requireProxySession(request);
    if (unauthorized) return unauthorized;
    const response = await postToBackend(
        "/api/labels",
        { method: "GET" },
        "labels",
        request.signal,
        request,
    );
    return passThrough(response);
}
