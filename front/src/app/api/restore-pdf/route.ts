import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
    const type = request.headers.get("Content-Type");
    if (!type?.toLowerCase().startsWith("multipart/form-data")) {
        const requestId = crypto.randomUUID();
        return Response.json(
            {
                code: "invalid_multipart",
                detail: "Ожидается PDF и отдельный YAML либо ZIP в multipart-запросе.",
                request_id: requestId,
            },
            { status: 415, headers: { "Cache-Control": "no-store", "X-Request-ID": requestId } },
        );
    }
    return passThrough(
        await postToBackend(
            "/api/restore-pdf",
            {
                method: "POST",
                headers: { "Content-Type": type },
                body: request.body,
                duplex: "half",
            } as RequestInit,
            "review-file",
            request.signal,
        ),
        ["Cache-Control", "X-Request-ID"],
    );
}
