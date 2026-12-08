import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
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
}
