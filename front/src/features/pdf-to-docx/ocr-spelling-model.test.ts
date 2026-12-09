import { expect, test } from "bun:test";

import {
    obviousSpellingReplacement,
    spellingReplacement,
    validSpellingReport,
} from "./ocr-spelling-model";

test("spelling replaces the chosen repeated occurrence after emoji, preserving all other text", () => {
    const text = "📎👍🏽 Колнчество; Колнчество 1250";
    const points = Array.from(text);
    const second = points.lastIndexOf("К");
    const issue = {
        start: second,
        end: second + 10,
        word: "Колнчество",
        suggestions: ["Количество"],
    };
    expect(spellingReplacement(text, issue, "Количество")).toBe("📎👍🏽 Колнчество; Количество 1250");
    expect(spellingReplacement(text, issue, "Стоимость")).toBeNull();
    expect(spellingReplacement("changed", issue, "Количество")).toBeNull();
    expect(
        spellingReplacement("е\u0308", { start: 0, end: 1, word: "е", suggestions: ["ё"] }, "ё"),
    ).toBeNull();
});

test("batch changes only explicitly reviewed rule proposals in the draft, with overlap protection", () => {
    const text = "догов0р: догов0р; 1 25O руб. НДС 2O% № А0-1250";
    const issues = [
        { start: 0, end: 7, word: "догов0р", suggestions: ["договор"], obvious: true },
        { start: 9, end: 16, word: "догов0р", suggestions: ["договор"], obvious: true },
    ];
    expect(obviousSpellingReplacement(text, issues)).toBe(
        "договор: договор; 1 25O руб. НДС 2O% № А0-1250",
    );
    expect(obviousSpellingReplacement(text, [...issues, issues[0]])).toBeNull();
    expect(obviousSpellingReplacement(text, [{ ...issues[0], obvious: false }])).toBeNull();
});

test("malformed or stale reports are rejected rather than guessed", () => {
    const report = {
        issues: [{ start: 0, end: 10, word: "Колнчество", suggestions: ["Количество"] }],
        checked_words: 1,
        skipped_words: 0,
        limited: false,
    };
    expect(validSpellingReport(report, "Колнчество")).toBe(true);
    expect(validSpellingReport(report, "Количество")).toBe(false);
    for (const bad of [
        null,
        {},
        { ...report, issues: [null] },
        { ...report, checked_words: -1 },
        { ...report, limited: "yes" },
        { ...report, issues: [{ ...report.issues[0], suggestions: [123] }] },
    ])
        expect(validSpellingReport(bad, "Колнчество")).toBe(false);
});

test("complete heading repairs preserve exact code points for split words and a spurious digit", () => {
    const text = "Н аименование работ 6 и затрат, единица измерения";
    const issues = [
        { start: 0, end: 13, word: "Н аименование", suggestions: ["Наименование"], obvious: true },
        { start: 14, end: 21, word: "работ 6", suggestions: ["работ"], obvious: true },
    ];
    expect(
        validSpellingReport({ issues, checked_words: 0, skipped_words: 0, limited: false }, text),
    ).toBe(true);
    expect(obviousSpellingReplacement(text, issues)).toBe(
        "Наименование работ и затрат, единица измерения",
    );
    expect(obviousSpellingReplacement(text, [{ ...issues[1], word: "работ 7" }])).toBeNull();
});
