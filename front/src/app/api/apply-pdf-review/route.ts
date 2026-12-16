import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
    try {
        const response = await postToBackend(
            "/api/apply-pdf-review",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: request.body,
                duplex: "half",
            } as RequestInit,
            "review-file",
            request.signal,
        );
        return passThrough(response, ["Cache-Control", "Content-Disposition"]);
    } catch (error) {
        if (request.signal.aborted) throw error;
        return Response.json(
            {
                code: "pdf_export_unavailable",
                detail: "Связь с сервером прервалась. Решения сохранены в этой вкладке. Повторите формирование PDF.",
                request_id: crypto.randomUUID(),
            },
            { status: 503, headers: { "Cache-Control": "no-store" } },
        );
    }
}
