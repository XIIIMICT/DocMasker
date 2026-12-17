import { isThemePreference, type ThemePreference } from "@/shared/theme-preference";

export async function updateUserTheme(theme: ThemePreference): Promise<ThemePreference> {
    const response = await fetch("/api/auth/profile", {
        body: JSON.stringify({ theme }),
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        method: "PATCH",
    });
    if (!response.ok) throw new Error("Не удалось сохранить тему оформления.");

    const payload: unknown = await response.json().catch(() => null);
    if (
        !payload ||
        typeof payload !== "object" ||
        !("theme" in payload) ||
        !isThemePreference(payload.theme)
    ) {
        throw new Error("Не удалось сохранить тему оформления.");
    }
    return payload.theme;
}
