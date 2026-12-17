import { randomUUID } from "node:crypto";

import { passThrough, postToBackend, requireProxySession } from "@/shared/api/proxy";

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
                const requestId = randomUUID();
                return Response.json(
                    {
                        code: "profile_settings_too_large",
                        detail: "Настройки профиля превышают допустимый размер.",
                        request_id: requestId,
                    },
                    {
                        status: 413,
                        headers: {
                            "Cache-Control": "no-store",
                            Pragma: "no-cache",
                            "X-Request-ID": requestId,
                        },
                    },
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
