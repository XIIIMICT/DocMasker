import { randomUUID } from "node:crypto";

import { preferencesScope } from "@/features/masking-profiles/storage-scope";
import { passThrough, postToBackend, requireProxySession } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const unauthorized = requireProxySession(request);
    if (unauthorized) return unauthorized;
    const scope = preferencesScope(request);
    if (!scope) {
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

    const format = new URL(request.url).searchParams.get("format") ?? "";
    const response = await postToBackend(
        `/api/masking-profiles?format=${encodeURIComponent(format)}`,
        { method: "GET" },
        "labels",
        request.signal,
        request,
    );
    if (!response.ok) return passThrough(response);

    const headers = new Headers({ "Cache-Control": "no-store", Pragma: "no-cache" });
    const requestId = response.headers.get("X-Request-ID");
    if (requestId) headers.set("X-Request-ID", requestId);
    return Response.json({ ...(await response.json()), storage_scope: scope }, { headers });
}
