import { passThrough, postToBackend } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
    return passThrough(
        await postToBackend("/api/session", { method: "GET" }, "labels", request.signal),
    );
}
