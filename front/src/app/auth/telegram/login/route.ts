import { NextResponse } from "next/server";

import { createTelegramFlow, flowCookieNames } from "@/shared/auth/telegram";

export const dynamic = "force-dynamic";

export function GET() {
    try {
        const flow = createTelegramFlow();
        const response = NextResponse.redirect(flow.authorizationUrl);
        const secure =
            new URL(process.env.AUTH_APP_ORIGIN ?? "http://localhost").protocol === "https:";
        const cookies = flowCookieNames();
        for (const [key, value] of Object.entries({
            [cookies.state]: flow.state,
            [cookies.nonce]: flow.nonce,
            [cookies.verifier]: flow.verifier,
        })) {
            response.cookies.set(key, value, {
                httpOnly: true,
                secure,
                sameSite: "lax",
                path: "/",
                maxAge: 600,
            });
        }
        return response;
    } catch {
        return NextResponse.redirect(
            new URL("/login?error=setup", process.env.AUTH_APP_ORIGIN ?? "http://localhost"),
        );
    }
}
