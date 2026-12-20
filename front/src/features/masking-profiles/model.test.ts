import { describe, expect, test } from "bun:test";

import {
    choiceFromSnapshot,
    freezeSnapshot,
    readStore as readScopedStore,
    sameAttributes,
    saveProfile,
    STORAGE_KEY,
    storageKey,
    type Profile,
} from "./model";
const builtin: Profile = {
    id: "ai",
    name: "Встроенный",
    description: "",
    schema_version: 1,
    profile_version: 1,
    attribute_ids: ["person", "amount"],
    builtin: true,
};
const scope = "a".repeat(64);
const storage = (value: unknown) => ({ getItem: (_key: string) => JSON.stringify(value) });
const readStore = (value: Pick<Storage, "getItem">) => readScopedStore(value, scope);
function at<T>(values: readonly T[], index: number): T {
    const value = values[index];
    if (value === undefined) throw new Error("Expected test fixture item is missing.");
    return value;
}
describe("browser selection profiles", () => {
    test("a resumed result keeps the analyzed selection when the local template changes", () => {
        const snapshot = {
            format: "text" as const,
            profile_id: builtin.id,
            schema_version: 1,
            profile_version: 1,
            registry_version: 1,
            engine_version: "test",
            snapshot_id: "a".repeat(64),
            attribute_ids: ["person"],
        };
        const choice = choiceFromSnapshot(snapshot, [builtin]);
        expect(choice.attributes).toEqual(["person"]);
        expect(choice.profile).toEqual(builtin);
        expect(sameAttributes(choice.attributes, choice.profile.attribute_ids)).toBe(false);
        const missing = choiceFromSnapshot(snapshot, [{ ...builtin, profile_version: 2 }]);
        expect(missing.profile.name).toBe("Профиль задания");
        expect(missing.profile.attribute_ids).toEqual(["person"]);
        expect(missing.snapshot?.attribute_ids).toEqual(["person"]);
    });
    test("manual state is derived from sets, including return to original", () => {
        expect(sameAttributes(["amount", "person"], builtin.attribute_ids)).toBe(true);
        expect(sameAttributes(["person"], builtin.attribute_ids)).toBe(false);
        expect(sameAttributes([], builtin.attribute_ids)).toBe(false);
    });
    test("clone stores the full set and cannot mutate the built-in", () => {
        const attrs = ["person"];
        const saved = saveProfile(
            { profile: builtin, attributes: attrs },
            "Мой профиль",
            "Проверка",
        );
        attrs.push("amount");
        expect(saved.attribute_ids).toEqual(["person"]);
        expect(saved.based_on).toBe("ai");
        expect(saved.profile_version).toBe(1);
        expect(builtin.attribute_ids).toEqual(["person", "amount"]);
        expect(() =>
            saveProfile({ profile: builtin, attributes: attrs }, "Изменить", "", builtin),
        ).toThrow();
    });
    test("custom update keeps ID and increments version without mutating old snapshot", () => {
        const first = saveProfile({ profile: builtin, attributes: ["person"] }, "Первый", "");
        const next = saveProfile(
            { profile: first, attributes: ["person", "amount"] },
            "Второй",
            "",
            first,
        );
        expect(next.id).toBe(first.id);
        expect(next.profile_version).toBe(2);
        expect(first.attribute_ids).toEqual(["person"]);
        expect(next.created_at).toBe(first.created_at);
    });
    test("new registry types do not expand persisted profiles", () => {
        const p = saveProfile({ profile: builtin, attributes: ["person"] }, "Сохранённый", "");
        expect(
            at(
                readStore(storage({ schema_version: 1, profiles: [p], lastProfileId: p.id }))
                    .profiles,
                0,
            ).attribute_ids,
        ).toEqual(["person"]);
    });
    test("snapshot is immutable and independent of later edits", () => {
        const attributes = ["person"];
        const snap = freezeSnapshot({
            format: "docx",
            profile_id: "ai",
            profile_version: 1,
            registry_version: 1,
            attribute_ids: attributes,
            schema_version: 1,
            engine_version: "test",
            snapshot_id: "synthetic",
        });
        attributes.push("amount");
        expect(snap.attribute_ids).toEqual(["person"]);
        expect(Object.isFrozen(snap)).toBe(true);
        expect(Object.isFrozen(snap.attribute_ids)).toBe(true);
    });
    test("invalid storage, reserved IDs and version mismatch are not trusted", () => {
        expect(readStore({ getItem: () => "{" }).profiles).toEqual([]);
        expect(readStore(storage({ schema_version: 2, profiles: [] })).lastProfileId).toBe("ai");
        expect(readStore(storage({ schema_version: 1, profiles: [builtin] })).profiles).toEqual([]);
        const p = saveProfile({ profile: builtin, attributes: ["person"] }, "Мой", "");
        expect(
            readStore(
                storage({
                    schema_version: 1,
                    profiles: [{ ...p, attribute_ids: ["person", "person"] }],
                }),
            ).profiles,
        ).toEqual([]);
    });
    test("empty and overlong profiles cannot be saved", () => {
        expect(() => saveProfile({ profile: builtin, attributes: [] }, "Мой", "")).toThrow();
        expect(() => saveProfile({ profile: builtin, attributes: ["person"] }, " ", "")).toThrow();
        expect(() =>
            saveProfile({ profile: builtin, attributes: ["person"] }, "Мой", "x".repeat(241)),
        ).toThrow();
    });
    test("stored preferences whitelist fields instead of retaining arbitrary data", () => {
        const p = saveProfile({ profile: builtin, attributes: ["person"] }, "Мой", "");
        const value = readStore(
            storage({
                schema_version: 1,
                profiles: [{ ...p, document: "synthetic", decisions: ["accepted"] }],
            }),
        );
        expect(JSON.stringify(value)).not.toContain("synthetic");
        expect(JSON.stringify(value)).not.toContain("decisions");
        expect(storageKey(scope)).not.toBe(storageKey("b".repeat(64)));
        expect(STORAGE_KEY).toBe("docmasker.masking-profiles.v1");
    });
});
