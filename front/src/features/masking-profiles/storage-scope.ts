import { createHmac } from "node:crypto";

import { getSessionConfig, sessionFromRequest } from "@/shared/auth/session";

/** Derive an opaque browser preference scope from the verified OIDC session. */
export function preferencesScope(request: Request): string | null {
    const session = sessionFromRequest(request);
    if (!session) return null;
    return createHmac("sha256", getSessionConfig().secret)
        .update(`masking-profiles:v1:${session.issuer}:${session.sub}`)
        .digest("hex");
}
