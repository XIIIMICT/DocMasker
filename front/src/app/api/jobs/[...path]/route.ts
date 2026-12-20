import { passThrough, postToBackend, proxyError, requireProxySession } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

const jobId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
type JobContext = { params: Promise<{ path: string[] }> };

async function forward(request: Request, { params }: JobContext) {
    const denied = requireProxySession(request);
    if (denied) return denied;
    const { path } = await params;
    const [id, action] = path;
    const cancel = request.method === "DELETE";
    const result = !cancel && path.length === 2 && action === "result";
    // Next supplies decoded segments. Never forward arbitrary path components.
    if (!id || !jobId.test(id) || (path.length !== 1 && !result)) {
        return proxyError(404, "job_not_found", "Задание не найдено.");
    }
    const response = await postToBackend(
        `/api/jobs/${id}${result ? "/result" : ""}`,
        { method: request.method },
        cancel ? "job-cancel" : result ? "job-result" : "job-status",
        request.signal,
        request,
    );
    return passThrough(response, ["Content-Disposition", "Retry-After"]);
}

export { forward as GET, forward as DELETE };
