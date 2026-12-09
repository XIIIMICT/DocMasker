import { NextRequest, NextResponse } from "next/server";

import { temporaryAccessEnabled } from "@/shared/auth/access-mode";
import { appOrigin, sessionCookieName, verifySessionToken } from "@/shared/auth/telegram";

const PUBLIC_PATHS = new Set([
    "/auth/telegram/login",
    "/auth/telegram/callback",
    "/api/auth/telegram/widget",
    "/api/auth/logout",
    "/api/auth/temporary",
    "/api/auth/telegram/webhook",
    "/api/health",
]);

export async function proxy(request: NextRequest) {
    const { pathname } = request.nextUrl;
    if (PUBLIC_PATHS.has(pathname)) return NextResponse.next();
    const token = request.cookies.get(sessionCookieName())?.value;
    const valid = token ? await verifySessionToken(token) : false;
    if (pathname === "/login" || pathname === "/login/alternative") {
        return valid ? NextResponse.redirect(new URL("/", appOrigin())) : NextResponse.next();
    }
    if (valid) return NextResponse.next();
    if (pathname.startsWith("/api/")) {
        return NextResponse.json(
            {
                code: "authentication_required",
                detail: temporaryAccessEnabled()
                    ? "Нажмите «Войти» на стартовой странице."
                    : "Войдите через Telegram.",
                request_id: crypto.randomUUID(),
            },
            { status: 401, headers: { "Cache-Control": "no-store" } },
        );
    }
    return NextResponse.redirect(new URL("/login", appOrigin()));
}

export const config = {
    matcher: ["/api/:path*", "/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};
