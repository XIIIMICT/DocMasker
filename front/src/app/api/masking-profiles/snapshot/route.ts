import { randomUUID } from "node:crypto";

import { passThrough, postToBackend } from "@/shared/api/proxy";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader)
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 8192) {
                await reader.cancel();
                return Response.json(
                    {
                        code: "profile_settings_too_large",
                        detail: "Настройки профиля превышают допустимый размер.",
                        request_id: randomUUID(),
                    },
                    { status: 413 },
                );
            }
            chunks.push(value);
        }
    return passThrough(
        await postToBackend(
            "/api/masking-profiles/snapshot",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: Buffer.concat(chunks).toString("utf8"),
            },
            "labels",
            request.signal,
        ),
    );
}
