import { randomUUID } from "node:crypto";

import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
    return passThrough(
        await postToBackend("/api/review-pdf", { method: "GET" }, "job-status", request.signal),
        ["Cache-Control", "X-Request-ID"],
    );
}

export async function POST(request: Request) {
    const contentType = request.headers.get("Content-Type");
    if (!contentType?.toLowerCase().startsWith("multipart/form-data")) {
        return Response.json(
            {
                code: "invalid_multipart",
                detail: "Ожидается multipart-запрос с файлом.",
                request_id: randomUUID(),
            },
            { status: 415 },
        );
    }
    const response = await postToBackend(
        "/api/review-pdf",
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
