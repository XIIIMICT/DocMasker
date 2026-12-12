import { randomUUID } from "node:crypto";

import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
    if (process.env.NEXT_PUBLIC_OFFICE_BATCH_PREVIEW !== "true") {
        return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    const contentType = request.headers.get("Content-Type");
    if (!contentType?.toLowerCase().startsWith("multipart/form-data")) {
        return Response.json(
            {
                code: "invalid_multipart",
                detail: "Ожидается ZIP с файлами DOCX и RTF.",
                request_id: randomUUID(),
            },
            { status: 415, headers: { "Cache-Control": "no-store" } },
        );
    }
    const response = await postToBackend(
        "/api/review-batch/inspect",
        {
            method: "POST",
            headers: { "Content-Type": contentType },
            body: request.body,
            duplex: "half",
        } as RequestInit,
        "review-file",
        request.signal,
    );
    return passThrough(response, ["Cache-Control", "X-Request-ID"]);
}
