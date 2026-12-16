import { passThrough, postToBackend } from "@/shared/api/proxy";
import type { ProxyRoute } from "@/shared/api/timeouts";

export const dynamic = "force-dynamic";

/**
 * Proxy the durable-job API (ADR-0002) to the backend. Short JSON requests use
 * the 15 s timeout; result downloads are streamed through unchanged (including
 * Cache-Control: no-store) with the finite result timeout. The opaque job id is
 * the only path parameter.
 */
async function forward(request: Request, path: string, route: ProxyRoute): Promise<Response> {
    const contentType = request.headers.get("Content-Type");
    const init: RequestInit = { method: request.method };
    if (request.method !== "GET" && request.method !== "HEAD") {
        // Stream the body instead of buffering it into an ArrayBuffer (§8.5).
        init.body = request.body;
        if (contentType) init.headers = { "Content-Type": contentType };
    }
    const response = await postToBackend(path, init, route, request.signal);
    return passThrough(response, [
        "Content-Type",
        "Content-Disposition",
        "Cache-Control",
        "X-Request-ID",
    ]);
}

export async function POST(request: Request) {
    return forward(request, "/api/jobs", "job-submit");
}

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function invalidPath() {
    return Response.json(
        { code: "not_found", detail: "Задание недоступно.", request_id: crypto.randomUUID() },
        { status: 404, headers: { "Cache-Control": "no-store" } },
    );
}

export async function GET(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
    const { path } = await params;
    if (path.length === 1 && path[0] === "documents") {
        return forward(request, "/api/jobs/documents", "job-status");
    }
    if (
        !JOB_ID.test(path[0] ?? "") ||
        (path.length !== 1 && !(path.length === 2 && path[1] === "result"))
    )
        return invalidPath();
    const joined = path.join("/");
    const route: ProxyRoute = joined.endsWith("/result") ? "job-result" : "job-status";
    return forward(request, `/api/jobs/${joined}`, route);
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ path: string[] }> },
) {
    const { path } = await params;
    if (!JOB_ID.test(path[0] ?? "")) return invalidPath();
    if (path.length !== 1 && !(path.length === 2 && path[1] === "artifacts")) {
        return invalidPath();
    }
    return forward(request, `/api/jobs/${path.join("/")}`, "job-cancel");
}
