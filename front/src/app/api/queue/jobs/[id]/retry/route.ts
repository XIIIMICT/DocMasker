import { passThrough, postToBackend, proxyError, requireProxySession } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
    const denied = requireProxySession(request);
    if (denied) return denied;
    const { id } = await params;
    if (!UUID.test(id)) return proxyError(404, "job_not_found", "Задание не найдено.");
    const response = await postToBackend(
        `/api/queue/jobs/${id}/retry`,
        { method: "POST" },
        "job-status",
        request.signal,
        request,
    );
    return passThrough(response);
}
