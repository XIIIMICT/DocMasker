import { passThrough, postToBackend, proxyError, requireProxySession } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const FILE =
    /^(?:page-[0-9]{4}\.png|masked\.pdf|keys\.yaml|restored\.pdf|recognized\.docx|recognized\.xlsx|handoff\.json|helper\.json)$/;
type Context = { params: Promise<{ path: string[] }> };

async function forward(request: Request, { params }: Context) {
    const denied = requireProxySession(request);
    if (denied) return denied;
    const path = (await params).path;
    const [root, id, action, name] = path;
    const method = request.method.toUpperCase();
    const feature = method === "GET" && root === "features" && path.length === 1;
    const upload =
        method === "POST" && (root === "reviews" || root === "recover") && path.length === 1;
    const job = root === "jobs" && !!id && UUID.test(id);
    const status = method === "GET" && job && path.length === 2;
    const operation = method === "POST" && job && action === "actions" && path.length === 3;
    const retry = method === "POST" && job && action === "retry" && path.length === 3;
    const draft = ["GET", "PUT"].includes(method) && job && action === "draft" && path.length === 3;
    const file =
        method === "GET" &&
        job &&
        action === "files" &&
        !!name &&
        FILE.test(name) &&
        path.length === 4;
    if (!(feature || upload || status || operation || retry || file || draft))
        return proxyError(404, "job_not_found", "Задание не найдено.");
    const contentType = request.headers.get("Content-Type");
    const init = {
        method,
        ...(contentType ? { headers: { "Content-Type": contentType } } : {}),
        ...(upload || operation || (draft && method === "PUT")
            ? { body: request.body, duplex: "half" }
            : {}),
    } as RequestInit;
    const response = await postToBackend(
        `/api/pdf/${path.join("/")}`,
        init,
        upload ? "mask-file" : file ? "job-result" : "job-status",
        request.signal,
        request,
    );
    return passThrough(response, ["Content-Disposition", "Retry-After"]);
}

export { forward as GET, forward as POST, forward as PUT };
