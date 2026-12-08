import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";

import { preferencesScope } from "@/features/masking-profiles/storage-scope";
import { passThrough, postToBackend } from "@/shared/api/proxy";
import { sessionCookieName } from "@/shared/auth/telegram";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
    const scope = await preferencesScope(request.cookies.get(sessionCookieName())?.value ?? "");
    if (!scope)
        return Response.json(
            {
                code: "authentication_required",
                detail: "Войдите на стартовой странице.",
                request_id: randomUUID(),
            },
            { status: 401 },
        );
    const format = new URL(request.url).searchParams.get("format") ?? "";
    const response = await postToBackend(
        `/api/masking-profiles?format=${encodeURIComponent(format)}`,
        { method: "GET" },
        "labels",
        request.signal,
    );
    if (!response.ok) return passThrough(response);
    return Response.json(
        { ...(await response.json()), storage_scope: scope },
        { headers: { "Cache-Control": "no-store" } },
    );
}
