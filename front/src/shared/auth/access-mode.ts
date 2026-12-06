/** Temporary access is an explicit deployment switch; Telegram is the default. */
export function temporaryAccessEnabled(): boolean {
    return process.env.AUTH_ACCESS_MODE?.trim() === "temporary";
}
