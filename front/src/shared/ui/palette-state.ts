export type Palette = "default" | "corporate";
export const PALETTE_STORAGE_KEY = "kashtanka.palette";

export function resolvePalette(enabled: boolean, value: string | null): Palette {
    return enabled && value === "corporate" ? "corporate" : "default";
}

export function readPalette(enabled: boolean, storage: Pick<Storage, "getItem">): Palette {
    try {
        return resolvePalette(enabled, storage.getItem(PALETTE_STORAGE_KEY));
    } catch {
        return "default";
    }
}

/** Runs in head before body paint; the flag is server-owned and never storage-owned. */
export function paletteBootstrap(enabled: boolean): string {
    return `(function(){var p="default";try{if(${JSON.stringify(enabled)}&&localStorage.getItem("${PALETTE_STORAGE_KEY}")==="corporate")p="corporate"}catch(e){}document.documentElement.dataset.theme=p})()`;
}
