import { describe, expect, test } from "bun:test";

import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";

import guide from "../guide.ru.json";
import {
    publicReleases,
    releaseHistory,
    validateReleaseHistory,
    type ReleaseEntry,
    type ReleaseHistoryData,
} from "../release-history";

const entry = (version: string, releasedAt: string): ReleaseEntry => ({
    version,
    title: "Синтетический выпуск",
    releasedAt,
    audience: "operators",
    added: ["Синтетическое изменение для теста"],
    improved: [],
    fixed: [],
    important: [],
});
const history = (...releases: ReleaseEntry[]): ReleaseHistoryData => ({
    schemaVersion: 1,
    releases,
    draft: null,
});

describe("authored release history", () => {
    test("validates the actual file without inventing a public release for a draft", () => {
        expect(() => validateReleaseHistory(releaseHistory)).not.toThrow();
        if (releaseHistory.draft) {
            expect("version" in releaseHistory.draft).toBe(false);
            expect("releasedAt" in releaseHistory.draft).toBe(false);
        }
    });
    test("new records appear first without a component change", () => {
        const source = history(
            entry("0.0.2-test", "2026-01-02"),
            entry("0.0.1-test", "2026-01-01"),
        );
        validateReleaseHistory(source);
        expect(publicReleases(source).map((item) => item.version)).toEqual([
            "0.0.2-test",
            "0.0.1-test",
        ]);
    });
    test("duplicate versions and non-descending dates fail", () => {
        expect(() =>
            validateReleaseHistory(
                history(entry("0.0.1-test", "2026-01-02"), entry("0.0.1-test", "2026-01-01")),
            ),
        ).toThrow("unique");
        expect(() =>
            validateReleaseHistory(
                history(entry("0.0.1-test", "2026-01-01"), entry("0.0.2-test", "2026-01-02")),
            ),
        ).toThrow("newest first");
        expect(() => validateReleaseHistory(history(entry("0.0.1-test", "2026-02-31")))).toThrow(
            "real ISO date",
        );
    });
    test("internal-only releases require a reason and create no empty public card", () => {
        const internal = {
            ...entry("0.0.2-test", "2026-01-02"),
            audience: "internal" as const,
            added: [],
            internalReason: "Обновление инфраструктуры без изменения интерфейса",
        };
        const source = history(internal, entry("0.0.1-test", "2026-01-01"));
        validateReleaseHistory(source);
        expect(publicReleases(source).map((item) => item.version)).toEqual(["0.0.1-test"]);
        expect(() => validateReleaseHistory(history({ ...internal, internalReason: "" }))).toThrow(
            "explicit reason",
        );
        expect(() =>
            validateReleaseHistory(history({ ...internal, audience: "operators" })),
        ).toThrow("operator-visible");
    });
});

describe("current guide truth guards", () => {
    test("covers exactly the configured label catalogue, with operator examples and limits", () => {
        expect(guide.types.map((item) => item.id).sort()).toEqual(
            LABEL_CATALOGUE.map((item) => item.id).sort(),
        );
        for (const row of guide.types)
            for (const key of [
                "word",
                "excel",
                "signals",
                "source",
                "why",
                "operator",
                "missed",
            ] as const)
                expect(row[key].trim().length).toBeGreaterThan(10);
        expect(guide.formats.map((item) => item.name)).toEqual([
            "Word (.docx)",
            "Excel (.xlsx)",
            "RTF (.rtf)",
            "Excel с VBA (.xlsm)",
            "Пакет документов",
            "PDF · скан (.pdf)",
        ]);
    });
    test("keys warnings are exact and money counterexamples are present", () => {
        expect(guide.warnings).toEqual([
            "YAML содержит исходные данные для восстановления. Не передавайте его вместе с замаскированным XLSX",
            "YAML содержит исходные данные для восстановления. Не передавайте его вместе с замаскированным DOCX",
        ]);
        expect(guide.moneyCounterexamples.map((item) => item.source)).toContain("НДС 20%");
        expect(guide.moneyCounterexamples.map((item) => item.source)).toContain("Договор № 1250");
    });
});
