import { createHmac } from "node:crypto";

import type { AuthSession } from "./session";
import { getSessionConfig } from "./session";

const CLAIMS = [
    "email",
    "name",
    "sub",
    "issuer",
    "preferred_username",
    "given_name",
    "family_name",
    "email_verified",
] as const;

const HEADER_NAMES = [
    "X-DocMasker-User-Email",
    "X-DocMasker-User-Name",
    "X-DocMasker-User-Sub",
    "X-DocMasker-User-Issuer",
    "X-DocMasker-Preferred-Username",
    "X-DocMasker-Given-Name",
    "X-DocMasker-Family-Name",
    "X-DocMasker-Email-Verified",
] as const;

export function buildIdentityHeaders(session: AuthSession): Headers {
    const headers = new Headers();
    const values = CLAIMS.map((claim) => {
        const value = session[claim];
        return value === undefined ? "" : String(value);
    });
    HEADER_NAMES.forEach((name, index) => {
        const value = values[index];
        if (value) headers.set(name, encodeURIComponent(value));
    });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const payload = [timestamp, ...values].join("\n");
    const signature = createHmac("sha256", getSessionConfig().secret).update(payload).digest("hex");
    headers.set("X-DocMasker-Identity-Timestamp", timestamp);
    headers.set("X-DocMasker-Identity-Signature", signature);
    return headers;
}
