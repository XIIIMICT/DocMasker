import { NextResponse } from "next/server";

import { sendAdminApproval } from "@/shared/auth/admin-notifications";
import {
    checkTelegramAccess,
    createSessionToken,
    sessionCookieName,
    sessionMaxAge,
    verifyTelegramWidgetPayload,
} from "@/shared/auth/telegram";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
    try {
        const payload = (await request.json()) as Record<string, unknown>;
        const identity = verifyTelegramWidgetPayload(payload);
        const access = await checkTelegramAccess(identity);
        if (access.status === "rejected") {
            return NextResponse.json({ error: "rejected" }, { status: 403 });
        }
        if (access.status === "pending") {
            if (access.notify) {
                let notification: Awaited<ReturnType<typeof sendAdminApproval>>;
                try {
                    notification = await sendAdminApproval(identity, access.request_id);
                } catch {
                    return NextResponse.json({ error: "notification" }, { status: 503 });
                }
                return NextResponse.json(
                    { error: notification.emailSent ? "pending" : "pending_email" },
                    { status: 202 },
                );
            }
            return NextResponse.json({ error: "pending" }, { status: 202 });
        }
        const response = NextResponse.json({ ok: true });
        response.cookies.set(sessionCookieName(), await createSessionToken(identity.id), {
            httpOnly: true,
            secure: true,
            sameSite: "lax",
            path: "/",
            maxAge: sessionMaxAge,
        });
        return response;
    } catch {
        return NextResponse.json({ error: "telegram" }, { status: 400 });
    }
}
