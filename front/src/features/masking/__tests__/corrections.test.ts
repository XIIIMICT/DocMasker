import { describe, expect, it } from "bun:test";

import {
    addEntity,
    deriveEntities,
    entityPlaceholders,
    expandWordLeft,
    expandWordRight,
    mergeRanges,
    moveEntity,
    remask,
    shrinkWordLeft,
    shrinkWordRight,
    withoutEntity,
    withLabel,
} from "@/features/masking/corrections";
import { validateKeysYaml, valuesFromKeys } from "@/shared/api/mask";

const INPUT = "Иван Петров, тел +7 900 123-45-67 приходите.";
const KEYS =
    'Профиль: russian-default\nФизлица:\n  - Иван Петров\nНомера телефонов:\n  - "+7 900 123-45-67"\n';
const RESULT = "[PERSON_1], тел [PHONE_1] приходите.";

function at<T>(values: readonly T[], index: number): T {
    const value = values[index];
    if (value === undefined) throw new Error("Expected test fixture item is missing.");
    return value;
}

describe("deriveEntities", () => {
    it("parses compound ids after the final underscore and rejects unknown labels", () => {
        const entities = deriveEntities(
            "Серия 45 12 345678",
            "Серия [PASSPORT_RU_1]",
            "Паспорт РФ:\n  - 45 12 345678\n",
        );
        expect(entities?.map(({ label, value }) => [label, value])).toEqual([
            ["passport_ru", "45 12 345678"],
        ]);
        expect(deriveEntities("[CUSTOM_1]", "[CUSTOM_1]", "")).toEqual([]);
    });

    it("aligns placeholders with offsets in the untouched original", () => {
        const entities = deriveEntities(INPUT, RESULT, KEYS);
        expect(entities).not.toBeNull();
        expect(entities?.map((entity) => [entity.label, entity.value])).toEqual([
            ["person", "Иван Петров"],
            ["phone", "+7 900 123-45-67"],
        ]);
        for (const entity of entities ?? []) {
            expect(INPUT.slice(entity.start, entity.end)).toBe(entity.value);
        }
    });

    it("gives each repeated value its own occurrence", () => {
        const repeated = "Иван Петров и снова Иван Петров";
        const masked = "[PERSON_1] и снова [PERSON_1]";
        const entities = deriveEntities(repeated, masked, "Физлица:\n  - Иван Петров\n");
        expect(entities?.length).toBe(2);
        expect(entities?.map((entity) => entity.start)).toEqual([0, 20]);
    });

    it("refuses to offer corrections when the result cannot be aligned", () => {
        expect(deriveEntities(INPUT, "совершенно другой текст", KEYS)).toBeNull();
    });

    it("refuses gaps before a repeated value or a literal even if the suffix aligns", () => {
        const keys = "Физлица:\n  - Иван Петров\n";
        expect(deriveEntities("пропуск Иван Петров", "[PERSON_1]", keys)).toBeNull();
        expect(deriveEntities("Иван Петров и ещё текст", "[PERSON_1] текст", keys)).toBeNull();
        expect(
            deriveEntities("Иван Петров и Иван Петров", "[PERSON_1] Иван Петров", keys),
        ).toBeNull();
    });
});

describe("remask", () => {
    it("keeps the backend result and keys byte-for-byte when nothing changed", () => {
        const entities = deriveEntities(INPUT, RESULT, KEYS) ?? [];
        const outcome = remask(INPUT, entities);
        expect(outcome.result).toBe(RESULT);
        expect(outcome.keys).toContain('  - "Иван Петров"');
        expect(validateKeysYaml(outcome.keys)).toBeNull();
        expect(outcome.stats.total).toBe(2);
    });

    it("moves a value to another section when its label changes", () => {
        const entities = deriveEntities(INPUT, RESULT, KEYS) ?? [];
        const first = at(entities, 0);
        const outcome = remask(INPUT, withLabel(entities, first.id, "organization"));
        expect(outcome.result).toBe("[ORGANIZATION_1], тел [PHONE_1] приходите.");
        expect(outcome.keys).toContain('Организации:\n  - "Иван Петров"');
        expect(outcome.keys).not.toContain("Физлица:");
        expect(outcome.stats.byLabel).toEqual({ phone: 1, organization: 1 });
    });

    it("restores an unmasked value when its entity is removed", () => {
        const entities = deriveEntities(INPUT, RESULT, KEYS) ?? [];
        const outcome = remask(INPUT, withoutEntity(entities, at(entities, 0).id));
        expect(outcome.result).toBe("Иван Петров, тел [PHONE_1] приходите.");
        expect(outcome.stats.total).toBe(1);
    });

    it("reuses one placeholder for identical values", () => {
        const repeated = "Иван Петров и снова Иван Петров";
        const entities =
            deriveEntities(
                repeated,
                "[PERSON_1] и снова [PERSON_1]",
                "Физлица:\n  - Иван Петров\n",
            ) ?? [];
        const outcome = remask(repeated, entities);
        expect(outcome.result).toBe("[PERSON_1] и снова [PERSON_1]");
        expect(outcome.keys).toBe('Профиль: russian-default\nФизлица:\n  - "Иван Петров"\n');
        expect(outcome.stats.uniqueByLabel).toEqual({ person: 1 });
    });

    it("escapes values as YAML 1.2 double-quoted scalars", () => {
        const text = 'Он сказал "привет".';
        const outcome = remask(text, [
            { id: "e0", label: "person", value: text, start: 0, end: text.length },
        ]);
        expect(outcome.keys).toContain('  - "Он сказал \\"привет\\"."');
        expect(validateKeysYaml(outcome.keys)).toBeNull();
        expect(valuesFromKeys(outcome.keys)).toEqual([text]);
    });
});

describe("selection helpers", () => {
    const entities = deriveEntities(INPUT, RESULT, KEYS) ?? [];

    it("moves an entity onto a new fragment of the original", () => {
        const start = INPUT.indexOf("приходите");
        const first = at(entities, 0);
        const moved = moveEntity(entities, INPUT, first.id, start, start + 9);
        expect(moved?.find((entity) => entity.id === first.id)?.value).toBe("приходите");
        expect(remask(INPUT, moved ?? []).result).toContain("[PERSON_1]");
    });

    it("clamps a selection instead of letting entities overlap", () => {
        const phone = at(entities, 1);
        const moved = moveEntity(
            entities,
            INPUT,
            at(entities, 0).id,
            phone.start + 2,
            phone.end + 2,
        );
        expect(moved).toBeNull();
    });

    it("adds a new entity from a non-overlapping selection", () => {
        const start = INPUT.indexOf("приходите");
        const added = addEntity(entities, INPUT, start, start + 9, "address");
        expect(added?.length).toBe(3);
        expect(entityPlaceholders(added ?? [])).toContain("[ADDRESS_1]");
    });

    it("refuses an overlapping new entity", () => {
        expect(addEntity(entities, INPUT, 0, 5, "address")).toBeNull();
    });
});

describe("range editing helpers", () => {
    const phone = { start: INPUT.indexOf("+7"), end: INPUT.indexOf("+7") + 16 };

    it("expands by one word in both directions", () => {
        const left = expandWordLeft(INPUT, phone);
        expect(INPUT.slice(left.start, left.end)).toBe("тел +7 900 123-45-67");
        const right = expandWordRight(INPUT, { start: 0, end: 11 });
        expect(INPUT.slice(right.start, right.end)).toBe("Иван Петров, тел");
    });

    it("shrinks by one word and stops at a single word", () => {
        const right = shrinkWordRight(INPUT, phone);
        expect(right.end).toBeLessThan(phone.end);
        expect(INPUT.slice(right.start, right.end)).toBe("+7 900 123-45");
        const oneWord = { start: INPUT.indexOf("приходите"), end: INPUT.indexOf("приходите") + 9 };
        expect(shrinkWordRight(INPUT, oneWord)).toEqual(oneWord);
        expect(shrinkWordLeft(INPUT, oneWord)).toEqual(oneWord);
    });

    it("unions the current fragment with a selection", () => {
        const selection = { start: INPUT.indexOf("приходите"), end: INPUT.length - 1 };
        expect(mergeRanges({ start: 0, end: 11 }, selection)).toEqual({
            start: 0,
            end: selection.end,
        });
    });
});
