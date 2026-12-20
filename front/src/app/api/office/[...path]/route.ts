import { passThrough, postToBackend, proxyError, requireProxySession } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";
const idPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
type OfficeContext = { params: Promise<{ path: string[] }> };

async function forward(request: Request, { params }: OfficeContext) {
    const denied = requireProxySession(request);
    if (denied) return denied;
    const { path } = await params;
    const method = request.method.toUpperCase();
    const [root, id, action, artifact] = path;
    const features = method === "GET" && root === "features" && path.length === 1;
    const create = method === "POST" && root === "documents" && path.length === 1;
    const batch = method === "POST" && root === "batches" && path.length === 1;
    const recover = method === "POST" && root === "recover" && path.length === 1;
    const recovered =
        method === "GET" && root === "recover" && path.length === 2 && !!id && idPattern.test(id);
    const validId = root === "documents" && !!id && idPattern.test(id);
    const document = validId && path.length === 2 && ["GET", "PATCH", "DELETE"].includes(method);
    const confirm =
        validId &&
        path.length === 3 &&
        ["confirm", "retry"].includes(action ?? "") &&
        method === "POST";
    const download =
        validId &&
        path.length === 4 &&
        action === "artifacts" &&
        (artifact === "result" || artifact === "keys" || artifact === "pair") &&
        method === "GET";
    if (!(features || create || batch || recover || recovered || document || confirm || download))
        return proxyError(404, "office_not_found", "Документ не найден.");
    const hasBody =
        create ||
        batch ||
        recover ||
        (confirm && action === "confirm") ||
        (document && method === "PATCH");
    const contentType = request.headers.get("Content-Type");
    const init = {
        method,
        ...(contentType ? { headers: { "Content-Type": contentType } } : {}),
        ...(hasBody ? { body: request.body, duplex: "half" } : {}),
    } as RequestInit;
    const route =
        create || batch || recover
            ? "mask-file"
            : download || recovered
              ? "job-result"
              : "job-status";
    const response = await postToBackend(
        `/api/office/${path.join("/")}`,
        init,
        route,
        request.signal,
        request,
    );
    return passThrough(response, ["Content-Disposition", "Retry-After"]);
}

export { forward as GET, forward as POST, forward as PATCH, forward as DELETE };
