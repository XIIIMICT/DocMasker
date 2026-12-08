import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
    const { path } = await context.params;
    if (path.length !== 1 && !(path.length === 3 && path[1] === "pages")) {
        return new Response(null, { status: 404 });
    }
    const response = await postToBackend(
        `/api/pdf-review/${path.map(encodeURIComponent).join("/")}`,
        { method: "GET" },
        "review-file",
        request.signal,
    );
    return passThrough(response, ["Cache-Control"]);
}
