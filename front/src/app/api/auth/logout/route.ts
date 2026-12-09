import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { appOrigin, revokeSessionToken, sessionCookieName } from "@/shared/auth/telegram";

export async function POST(request: Request) {
    if (request.headers.get("origin") !== appOrigin())
        return new NextResponse(null, { status: 403 });
    const token = (await cookies()).get(sessionCookieName())?.value;
    try {
        if (token) await revokeSessionToken(token);
    } catch {
        return Response.json(
            {
                code: "logout_unavailable",
                detail: "Не удалось завершить сессию. Повторите выход.",
                request_id: crypto.randomUUID(),
            },
            { status: 503, headers: { "Cache-Control": "no-store" } },
        );
    }
    const publicOrigin = process.env.AUTH_APP_ORIGIN?.trim() || new URL(request.url).origin;
    const response = NextResponse.redirect(new URL("/login", publicOrigin), 303);
    response.headers.set("Cache-Control", "no-store, private");
    response.cookies.set(sessionCookieName(), "", {
        httpOnly: true,
        secure: new URL(request.url).protocol === "https:",
        sameSite: "lax",
        path: "/",
        maxAge: 0,
    });
    return response;
}
