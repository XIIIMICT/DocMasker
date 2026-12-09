export type Palette = "default" | "corporate";
export const PALETTE_STORAGE_KEY = "kashtanka.palette";

export function resolvePalette(enabled: boolean, value: string | null): Palette {
    return !enabled || value === "default" ? "default" : "corporate";
}

export function readPalette(enabled: boolean, storage: Pick<Storage, "getItem">): Palette {
    if (!enabled) return "default";
    try {
        return resolvePalette(enabled, storage.getItem(PALETTE_STORAGE_KEY));
    } catch {
        return resolvePalette(enabled, null);
    }
}

/** Runs in head before body paint; the flag is server-owned and never storage-owned. */
export function paletteBootstrap(enabled: boolean): string {
    const initial = resolvePalette(enabled, null);
    return `(function(){var p=${JSON.stringify(initial)};try{if(${JSON.stringify(enabled)}&&localStorage.getItem("${PALETTE_STORAGE_KEY}")==="default")p="default"}catch(e){}document.documentElement.dataset.theme=p})()`;
}
