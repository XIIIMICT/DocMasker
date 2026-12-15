import { protectArchive } from "./archive";
import { protectKeys } from "./crypto";

export type Profile = "basic" | "enhanced" | "strict";
export type RequestPassword = (minimum: number, opening: boolean) => Promise<string>;
let current: { profile: Profile; protect: boolean; ask: RequestPassword } | undefined;
export function registerProtection(settings: NonNullable<typeof current>) {
    current = settings;
    return () => {
        if (current === settings) current = undefined;
    };
}
export function promptUnlock() {
    if (!current) throw new Error("Для открытия нужен пароль.");
    return current.ask(1, true);
}
// Capture the policy before the asynchronous fetch. Never downgrade an in-flight export.
export function beginDownload(minimum: Profile = "basic") {
    const settings = current;
    return async (blob: Blob, name: string) => {
        const sensitive =
            /\.(ya?ml|zip)$/i.test(name) && name !== "documents.zip" && name !== "originals.zip";
        if (sensitive && (!settings || settings !== current))
            throw new DOMException("", "AbortError");
        if (
            sensitive &&
            settings &&
            (settings.protect || settings.profile !== "basic" || minimum !== "basic")
        ) {
            const strict = settings.profile === "strict" || minimum === "strict";
            const password = await settings.ask(strict ? 12 : 8, false);
            blob = /\.zip$/i.test(name)
                ? await protectArchive(
                      blob,
                      password,
                      strict || settings.profile === "basic",
                      name === "office-batch.zip",
                  )
                : await protectKeys(blob, password);
            if (blob.size > (/\.zip$/i.test(name) ? 128 : 56) * 1024 ** 2)
                throw new Error("Файл слишком большой.");
        }
        if (sensitive && current !== settings) throw new DOMException("", "AbortError");
        const url = URL.createObjectURL(blob);
        try {
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = name;
            anchor.click();
        } finally {
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
    };
}
export function downloadArtifact(blob: Blob, name: string) {
    void beginDownload()(blob, name).catch(reportFailure);
}
export function reportFailure(error: unknown) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    window.alert(
        "Не удалось защитить файл. Скачивание отменено. Проверьте размер комплекта и поддержку шифрования в браузере.",
    );
}
export async function downloadUrl(url: string, name: string, minimum: Profile = "basic") {
    const saveArtifact = beginDownload(minimum);
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error("Файл недоступен.");
    await saveArtifact(await response.blob(), name);
}
