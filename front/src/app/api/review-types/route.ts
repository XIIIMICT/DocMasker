import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
    const format = new URL(request.url).searchParams.get("format") ?? "";
    const response = await postToBackend(
        `/api/review-types?format=${encodeURIComponent(format)}`,
        { method: "GET" },
        "labels",
        request.signal,
    );
    return passThrough(response);
}
