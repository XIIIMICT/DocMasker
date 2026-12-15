import type { Profile } from "./download";

const storageKey = "kashtanka.profile-intent";
const lifetime = 10 * 60 * 1000;

export function readProfileIntent(): Profile | null {
    try {
        const saved = sessionStorage.getItem(storageKey);
        if (!saved) return null;
        const { profile, expires } = JSON.parse(saved);
        if (
            typeof expires === "number" &&
            expires > Date.now() &&
            (profile === "basic" || profile === "enhanced" || profile === "strict")
        )
            return profile;
    } catch {
        // The confirmation screen is also usable without browser storage.
    }
    return null;
}

export function rememberProfileIntent(profile: Profile) {
    try {
        sessionStorage.setItem(
            storageKey,
            JSON.stringify({ profile, expires: Date.now() + lifetime }),
        );
    } catch {
        // Authentication and profile confirmation must remain available.
    }
}

export function clearProfileIntent() {
    try {
        sessionStorage.removeItem(storageKey);
    } catch {
        // Storage is optional and may be denied by the browser.
    }
}
