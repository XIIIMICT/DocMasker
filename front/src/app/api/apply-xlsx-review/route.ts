import { randomUUID } from "node:crypto";

import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
    const contentType = request.headers.get("Content-Type");
    if (!contentType?.toLowerCase().startsWith("multipart/form-data")) {
        return Response.json(
            {
                code: "invalid_multipart",
                detail: "Ожидается multipart-запрос с файлом и решениями.",
                request_id: randomUUID(),
            },
            { status: 415 },
        );
    }
    const response = await postToBackend(
        "/api/apply-xlsx-review",
        {
            method: "POST",
            headers: { "Content-Type": contentType },
            body: request.body,
            duplex: "half",
        } as RequestInit,
        "mask-file",
        request.signal,
    );
    return passThrough(response, ["Content-Disposition", "Cache-Control", "X-Request-ID"]);
}
