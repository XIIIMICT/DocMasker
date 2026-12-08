/** Server-only opaque preference scope; no auth token or account ID reaches storage. */
import { createHmac } from "node:crypto";

import { decodeJwt } from "jose";

import { verifySessionToken } from "@/shared/auth/telegram";

export async function preferencesScope(token: string): Promise<string | null> {
    if (!(await verifySessionToken(token))) return null;
    const payload = decodeJwt(token);
    return createHmac("sha256", process.env.AUTH_SESSION_SECRET!)
        .update(`masking-profiles:v1:${payload.provider}:${payload.sub}`)
        .digest("hex");
}
