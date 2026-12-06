import { NextRequest, NextResponse } from "next/server";

import { sendAdminApproval } from "@/shared/auth/admin-notifications";
import {
    appOrigin,
    checkTelegramAccess,
    createSessionToken,
    exchangeTelegramCode,
    flowCookieNames,
    sessionCookieName,
    sessionMaxAge,
} from "@/shared/auth/telegram";

export const dynamic = "force-dynamic";

function clearFlowCookies(response: NextResponse) {
    const secure = new URL(process.env.AUTH_APP_ORIGIN ?? "http://localhost").protocol === "https:";
    for (const name of Object.values(flowCookieNames())) {
        response.cookies.set(name, "", {
            httpOnly: true,
            secure,
            sameSite: "lax",
            path: "/",
            maxAge: 0,
        });
    }
}

export async function GET(request: NextRequest) {
    const origin = appOrigin();
    const fail = () => {
        const response = NextResponse.redirect(new URL("/login?error=telegram", origin));
        clearFlowCookies(response);
        return response;
    };
    const code = request.nextUrl.searchParams.get("code");
    const state = request.nextUrl.searchParams.get("state");
    const cookies = flowCookieNames();
    const expectedState = request.cookies.get(cookies.state)?.value;
    const nonce = request.cookies.get(cookies.nonce)?.value;
    const verifier = request.cookies.get(cookies.verifier)?.value;
    if (!code || !state || !expectedState || state !== expectedState || !nonce || !verifier)
        return fail();

    try {
        const identity = await exchangeTelegramCode(code, verifier, nonce);
        const access = await checkTelegramAccess(identity);
        if (access.status === "rejected") {
            const response = NextResponse.redirect(new URL("/login?error=rejected", origin));
            clearFlowCookies(response);
            return response;
        }
        if (access.status === "pending") {
            try {
                if (access.notify) {
                    const notification = await sendAdminApproval(identity, access.request_id);
                    if (!notification.emailSent) {
                        const response = NextResponse.redirect(
                            new URL("/login?error=pending_email", origin),
                        );
                        clearFlowCookies(response);
                        return response;
                    }
                }
            } catch {
                const response = NextResponse.redirect(
                    new URL("/login?error=notification", origin),
                );
                clearFlowCookies(response);
                return response;
            }
            const response = NextResponse.redirect(new URL("/login?error=pending", origin));
            clearFlowCookies(response);
            return response;
        }
        const token = await createSessionToken(identity.id);
        const response = NextResponse.redirect(new URL("/", origin));
        clearFlowCookies(response);
        response.cookies.set(sessionCookieName(), token, {
            httpOnly: true,
            secure: new URL(origin).protocol === "https:",
            sameSite: "lax",
            path: "/",
            maxAge: sessionMaxAge,
        });
        return response;
    } catch {
        return fail();
    }
}
