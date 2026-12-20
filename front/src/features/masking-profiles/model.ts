import type { ProfileSnapshot as ApiSnapshot } from "@/shared/api/generated/openapi";

/** Selection templates contain configuration only, never document values or decisions. */
export type DocumentFormat = ApiSnapshot["format"];
export type Profile = {
    id: string;
    name: string;
    description: string;
    schema_version: number;
    profile_version: number;
    attribute_ids: string[];
    builtin?: boolean;
    based_on?: string;
    created_at?: string;
    updated_at?: string;
};
export type ProfileCatalogue = {
    storage_scope: string;
    format: DocumentFormat;
    registry_version: number;
    attributes: { id: string; title: string; group: string; support_status: string }[];
    groups: { id: string; title: string }[];
    profiles: Profile[];
    limitations: string[];
};
export type ProfileSnapshot = Readonly<
    Omit<ApiSnapshot, "attribute_ids"> & {
        attribute_ids: readonly string[];
    }
>;
export type ProfileChoice = { profile: Profile; attributes: string[]; snapshot?: ProfileSnapshot };
export type ValidatedChoice = ProfileChoice & { snapshot: ProfileSnapshot };
export const profilesEnabled = process.env.NEXT_PUBLIC_MASKING_PROFILES !== "false";
export const STORAGE_KEY = "docmasker.masking-profiles.v1";
export function storageKey(scope: string) {
    if (!/^[a-f0-9]{64}$/.test(scope))
        throw new Error("Не удалось определить область настроек браузера.");
    return `${STORAGE_KEY}:${scope}`;
}
export type ProfileStore = { schema_version: 1; profiles: Profile[]; lastProfileId: string };
export function sameAttributes(a: readonly string[], b: readonly string[]) {
    return a.length === b.length && a.every((id) => b.includes(id));
}
export function browserStore(scope: string): ProfileStore {
    try {
        return readStore(window.localStorage, scope);
    } catch {
        return { schema_version: 1, profiles: [], lastProfileId: "ai" };
    }
}

export function readStore(storage: Pick<Storage, "getItem">, scope: string): ProfileStore {
    const empty: ProfileStore = { schema_version: 1, profiles: [], lastProfileId: "ai" };
    try {
        const raw = JSON.parse(storage.getItem(storageKey(scope)) ?? "null");
        if (raw?.schema_version !== 1 || !Array.isArray(raw.profiles) || raw.profiles.length > 100)
            return empty;
        const profiles = raw.profiles
            .filter(
                (p: Profile) =>
                    /^custom-[0-9a-f-]{36}$/.test(p.id) &&
                    p.schema_version === 1 &&
                    Number.isInteger(p.profile_version) &&
                    p.profile_version > 0 &&
                    typeof p.name === "string" &&
                    p.name.trim().length > 0 &&
                    p.name.length <= 80 &&
                    typeof p.description === "string" &&
                    p.description.length <= 240 &&
                    Array.isArray(p.attribute_ids) &&
                    p.attribute_ids.length <= 32 &&
                    p.attribute_ids.every((id) => typeof id === "string") &&
                    new Set(p.attribute_ids).size === p.attribute_ids.length &&
                    !p.builtin,
            )
            .map((p: Profile) => ({
                id: p.id,
                name: p.name,
                description: p.description,
                schema_version: 1,
                profile_version: p.profile_version,
                attribute_ids: [...p.attribute_ids],
                based_on: typeof p.based_on === "string" ? p.based_on : undefined,
                created_at: p.created_at,
                updated_at: p.updated_at,
            }));
        return {
            schema_version: 1,
            profiles,
            lastProfileId: typeof raw.lastProfileId === "string" ? raw.lastProfileId : "ai",
        };
    } catch {
        return empty;
    }
}
/** A completed job owns the selection even if its local template was edited or removed. */
export function choiceFromSnapshot(snapshot: ProfileSnapshot, profiles: Profile[]): ProfileChoice {
    const profile = profiles.find(
        (item) =>
            item.id === snapshot.profile_id && item.profile_version === snapshot.profile_version,
    ) ?? {
        id: snapshot.profile_id,
        name: "Профиль задания",
        description: "",
        schema_version: snapshot.schema_version,
        profile_version: snapshot.profile_version,
        attribute_ids: [...snapshot.attribute_ids],
        builtin: true,
    };
    return { profile, attributes: [...snapshot.attribute_ids], snapshot: freezeSnapshot(snapshot) };
}

export function saveProfile(
    choice: ProfileChoice,
    name: string,
    description: string,
    existing?: Profile,
): Profile {
    if (
        !name.trim() ||
        name.trim().length > 80 ||
        description.length > 240 ||
        !choice.attributes.length
    )
        throw new Error("Укажите название до 80 символов и выберите хотя бы один атрибут.");
    if (existing?.builtin) throw new Error("Встроенный профиль нельзя изменить. Сохраните копию.");
    const now = new Date().toISOString();
    return {
        id: existing?.id ?? `custom-${crypto.randomUUID()}`,
        name: name.trim(),
        description,
        schema_version: 1,
        profile_version: (existing?.profile_version ?? 0) + 1,
        based_on: existing?.based_on ?? choice.profile.id,
        attribute_ids: [...choice.attributes],
        created_at: existing?.created_at ?? now,
        updated_at: now,
    };
}
/** Copies sever references to editable preferences; this is descriptive, not an export authority. */
export function freezeSnapshot(value: ProfileSnapshot): ProfileSnapshot {
    return Object.freeze({ ...value, attribute_ids: Object.freeze([...value.attribute_ids]) });
}
