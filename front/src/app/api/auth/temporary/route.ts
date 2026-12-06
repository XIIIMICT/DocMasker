import { NextResponse } from "next/server";

import { temporaryAccessEnabled } from "@/shared/auth/access-mode";
import {
    appOrigin,
    createTemporaryAccessToken,
    sessionCookieName,
    sessionMaxAge,
} from "@/shared/auth/telegram";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
    if (!temporaryAccessEnabled()) return new NextResponse(null, { status: 404 });
    const origin = appOrigin();
    if (request.headers.get("origin") !== origin) return new NextResponse(null, { status: 403 });
    try {
        const response = NextResponse.redirect(new URL("/", origin), 303);
        response.headers.set("Cache-Control", "no-store");
        response.cookies.set(sessionCookieName(), await createTemporaryAccessToken(), {
            httpOnly: true,
            secure: new URL(origin).protocol === "https:",
            sameSite: "lax",
            path: "/",
            maxAge: sessionMaxAge,
        });
        return response;
    } catch {
        return NextResponse.redirect(new URL("/login?error=setup", origin), 303);
    }
}
