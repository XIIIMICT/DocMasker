import { NextResponse } from "next/server";

import { sessionCookieName } from "@/shared/auth/telegram";

export function POST(request: Request) {
    const publicOrigin = process.env.AUTH_APP_ORIGIN?.trim() || new URL(request.url).origin;
    const response = NextResponse.redirect(new URL("/login", publicOrigin), 303);
    response.cookies.set(sessionCookieName(), "", {
        httpOnly: true,
        secure: new URL(request.url).protocol === "https:",
        sameSite: "lax",
        path: "/",
        maxAge: 0,
    });
    return response;
}
