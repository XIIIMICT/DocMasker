import { passThrough, postToBackend, requireProxySession } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
    const denied = requireProxySession(request);
    if (denied) return denied;
    const search = new URL(request.url).search;
    const response = await postToBackend(
        `/api/queue${search}`,
        { method: "GET" },
        "job-status",
        request.signal,
        request,
    );
    return passThrough(response);
}

export async function DELETE(request: Request) {
    const denied = requireProxySession(request);
    if (denied) return denied;
    const response = await postToBackend(
        "/api/queue",
        { method: "DELETE" },
        "job-status",
        request.signal,
        request,
    );
    return passThrough(response);
}
