import {
    freezeSnapshot,
    type ProfileCatalogue,
    type ProfileChoice,
    type DocumentFormat,
} from "./model";

async function fetchCatalogue(format: DocumentFormat, signal: AbortSignal) {
    for (const delay of [0, 400, 1200, 2400]) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        signal.throwIfAborted();
        const response = await fetch(`/api/masking-profiles?format=${format}`, {
            signal,
            cache: "no-store",
        }).catch((cause: unknown) => {
            signal.throwIfAborted();
            if (!(cause instanceof TypeError)) throw cause;
            return null;
        });
        if (response && ![502, 503, 504].includes(response.status)) return response;
    }
    throw new Error("Не удалось загрузить профили маскировки.");
}

export async function loadProfileCatalogue(
    format: DocumentFormat,
    signal: AbortSignal,
): Promise<ProfileCatalogue> {
    const response = await fetchCatalogue(format, signal);
    if (!response.ok) {
        throw new Error(
            response.status === 401
                ? "Сессия истекла. Войдите заново."
                : "Не удалось загрузить профили маскировки.",
        );
    }
    const catalogue: ProfileCatalogue = await response.json();
    if (catalogue.format !== format || !catalogue.profiles.length || !catalogue.attributes.length) {
        throw new Error("Нет доступных профилей для этого формата.");
    }
    return catalogue;
}

export async function validateProfileChoice(
    choice: ProfileChoice,
    format: DocumentFormat,
    registryVersion: number,
    signal?: AbortSignal,
) {
    const response = await fetch("/api/masking-profiles/snapshot", {
        method: "POST",
        signal: signal ?? null,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            format,
            profile_id: choice.profile.id,
            profile_version: choice.profile.profile_version,
            registry_version: registryVersion,
            attribute_ids: choice.attributes,
        }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.detail ?? "Не удалось проверить настройки профиля.");
    return { ...choice, attributes: [...body.attribute_ids], snapshot: freezeSnapshot(body) };
}
