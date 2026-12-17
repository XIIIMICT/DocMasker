import { passThrough, postToBackend, requireProxySession } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
    const denied = requireProxySession(request);
    if (denied) return denied;
    const contentType = request.headers.get("Content-Type");
    const response = await postToBackend(
        "/api/jobs",
        {
            method: "POST",
            headers: contentType ? { "Content-Type": contentType } : {},
            body: request.body,
            duplex: "half",
        } as RequestInit,
        "job-submit",
        request.signal,
        request,
    );
    return passThrough(response, ["Retry-After"]);
}
