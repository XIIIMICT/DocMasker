import { proxyMaskRequest } from "@/shared/api/mask-proxy";
import { proxyError, requireProxySession } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
    const unauthorized = requireProxySession(request);
    if (unauthorized) return unauthorized;
    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return proxyError(400, "bad_json", "Некорректный JSON.");
    }

    if (
        !body ||
        typeof body !== "object" ||
        !("text" in body) ||
        typeof body.text !== "string" ||
        body.text.trim().length === 0
    ) {
        return proxyError(422, "empty_text", "Текст пуст.");
    }

    return proxyMaskRequest(
        body.text,
        request.signal,
        request,
        "profile_snapshot" in body ? body.profile_snapshot : undefined,
        "processing_profile" in body ? body.processing_profile : undefined,
    );
}
