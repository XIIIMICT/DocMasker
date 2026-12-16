import { cookies } from "next/headers";

import { preferencesScope } from "@/features/masking-profiles/storage-scope";
import { temporaryAccessEnabled } from "@/shared/auth/access-mode";
import { sessionCookieName } from "@/shared/auth/telegram";

import { MaskerPage } from "./masker-page";

// SUPPORT_MAIL is a runtime server env var: the page must not be statically
// prerendered at build time (otherwise the button state freezes to the build
// environment and the mailbox value is baked into the prerendered HTML).
export const dynamic = "force-dynamic";

/**
 * «Связаться с разработчиком» mailbox (`SUPPORT_MAIL`), read on the server
 * and passed down as a prop — it is not a `NEXT_PUBLIC_` variable, so the
 * address never has to be baked into the client bundle. An empty value simply
 * hides the control in the header.
 */
export default async function Home() {
    const supportMail = (process.env.SUPPORT_MAIL ?? "").trim();
    const scope = await preferencesScope((await cookies()).get(sessionCookieName())?.value ?? "");
    // Temporary sign-in creates a new subject each time. The guide preference
    // belongs to this browser in temporary mode and to the account in Telegram mode.
    const welcomeScope = scope && temporaryAccessEnabled() ? "temporary-browser" : scope;
    return <MaskerPage supportMail={supportMail} preferenceScope={welcomeScope} />;
}
