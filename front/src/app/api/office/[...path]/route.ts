import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";
async function proxy(request: Request, context: { params: Promise<{ path: string[] }> }) {
    const { path } = await context.params;
    const route = path.join("/");
    if (
        !/^(queue(?:\/pdf\/[a-f0-9-]{36})?|features|strict-text|protected-text-unmask|documents-overview|restore-original|restore-batch(?:-progress)?|documents(?:\/[a-f0-9-]{36}(?:\/(?:source|result|keys|archive|confirm|retry))?)?|batches(?:\/[a-f0-9-]{36}(?:\/(?:start|result|package))?)?)$/.test(
            route,
        )
    ) {
        return Response.json(
            {
                code: "invalid_backend_route",
                detail: "Некорректный адрес запроса.",
                request_id: crypto.randomUUID(),
            },
            { status: 404 },
        );
    }
    const init: RequestInit = {
        method: request.method,
        headers: request.headers.has("Content-Type")
            ? { "Content-Type": request.headers.get("Content-Type")! }
            : {},
    };
    const profile = request.headers.get("X-Processing-Profile");
    if ((route === "strict-text" || route === "protected-text-unmask") && profile)
        init.headers = { ...init.headers, "X-Processing-Profile": profile };
    if (!["GET", "HEAD"].includes(request.method)) init.body = request.body;
    return passThrough(
        await postToBackend(`/api/office/${route}`, init, "review-file", request.signal),
        ["Content-Disposition", "X-Request-ID", "X-Accel-Buffering"],
    );
}
export const GET = proxy;
export const POST = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
