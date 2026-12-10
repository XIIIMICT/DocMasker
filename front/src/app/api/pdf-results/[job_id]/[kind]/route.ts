import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";
export async function GET(
    request: Request,
    context: { params: Promise<{ job_id: string; kind: string }> },
) {
    const { job_id, kind } = await context.params;
    if (!["pdf", "keys"].includes(kind)) {
        const requestId = crypto.randomUUID();
        return Response.json(
            { code: "pdf_unavailable", detail: "Результат недоступен.", request_id: requestId },
            { status: 404, headers: { "Cache-Control": "no-store", "X-Request-ID": requestId } },
        );
    }
    return passThrough(
        await postToBackend(
            `/api/pdf-results/${encodeURIComponent(job_id)}/${kind}`,
            { method: "GET" },
            "review-file",
            request.signal,
        ),
        ["Cache-Control", "Content-Disposition"],
    );
}
