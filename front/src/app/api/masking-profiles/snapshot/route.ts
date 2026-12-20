import { passThrough, postToBackend, proxyError, requireProxySession } from "@/shared/api/proxy";

export const dynamic = "force-dynamic";

const MAX_SNAPSHOT_BYTES = 8 * 1024;

export async function POST(request: Request): Promise<Response> {
    const unauthorized = requireProxySession(request);
    if (unauthorized) return unauthorized;

    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_SNAPSHOT_BYTES) {
                await reader.cancel();
                return proxyError(
                    413,
                    "profile_settings_too_large",
                    "Настройки профиля превышают допустимый размер.",
                );
            }
            chunks.push(value);
        }
    }

    const body = Buffer.concat(chunks).toString("utf8");
    return passThrough(
        await postToBackend(
            "/api/masking-profiles/snapshot",
            {
                method: "POST",
                headers: { "Content-Type": "application/json; charset=utf-8" },
                body,
            },
            "labels",
            request.signal,
            request,
        ),
    );
}
