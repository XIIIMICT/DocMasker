import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

async function forward(request: Request, context: { params: Promise<{ segments?: string[] }> }) {
    const { segments = [] } = await context.params;
    const path = segments.join("/");
    if (
        path &&
        path !== "spelling" &&
        !/^[0-9a-f-]{36}(?:\/(?:docx|xlsx)|\/pages\/[1-9][0-9]?)?$/.test(path)
    ) {
        const requestId = crypto.randomUUID();
        return Response.json(
            {
                code: "pdf_not_found",
                detail: "Документ не найден.",
                request_id: requestId,
            },
            { status: 404, headers: { "X-Request-ID": requestId, "Cache-Control": "no-store" } },
        );
    }
    try {
        const response = await postToBackend(
            `/api/pdf-to-docx${path ? `/${path}` : ""}`,
            {
                method: request.method,
                headers: {
                    "Content-Type": request.headers.get("Content-Type") ?? "application/json",
                },
                ...(request.method === "POST" ? { body: request.body, duplex: "half" } : {}),
            } as RequestInit,
            path === "spelling" ? "mask" : request.method === "POST" ? "review-file" : "job-status",
            request.signal,
        );
        const result = passThrough(response, ["Content-Disposition"]);
        result.headers.set("Cache-Control", "no-store");
        return result;
    } catch {
        const requestId = crypto.randomUUID();
        return Response.json(
            {
                code: "pdf_backend_unavailable",
                detail: "Обработка PDF недоступна. Повторите позже.",
                request_id: requestId,
            },
            { status: 502, headers: { "X-Request-ID": requestId } },
        );
    }
}

export const GET = forward;
export const POST = forward;
