import { exactCodePointRange } from "@/shared/ui/docx-coordinates";

export type SpellingIssue = {
    start: number;
    end: number;
    word: string;
    suggestions: string[];
    obvious?: boolean;
    reason?: string;
};
export type SpellingReport = {
    issues: SpellingIssue[];
    checked_words: number;
    skipped_words: number;
    limited: boolean;
};

/** A proposal may edit only its exact visual word, never a first equal occurrence. */
export function spellingReplacement(
    text: string,
    issue: SpellingIssue,
    replacement: string,
): string | null {
    const range = exactCodePointRange(text, issue.start, issue.end, issue.word);
    if (!range || !issue.suggestions.includes(replacement)) return null;
    return text.slice(0, range.start) + replacement + text.slice(range.end);
}

/** Prepare a visible draft only; callers still require the ordinary explicit save. */
export function obviousSpellingReplacement(text: string, issues: SpellingIssue[]): string | null {
    const applicable = issues.filter((issue) => issue.obvious === true);
    if (!applicable.length) return null;
    const ordered = applicable.toSorted((a, b) => b.start - a.start);
    let result = text;
    let boundary = Array.from(text).length;
    for (const issue of ordered) {
        if (issue.end > boundary || issue.suggestions.length !== 1) return null;
        const next = spellingReplacement(result, issue, issue.suggestions[0]);
        if (next === null) return null;
        result = next;
        boundary = issue.start;
    }
    return result;
}

export function validSpellingReport(value: unknown, text: string): value is SpellingReport {
    if (!value || typeof value !== "object") return false;
    const report = value as SpellingReport;
    return (
        Array.isArray(report.issues) &&
        report.issues.length <= 32 &&
        Number.isInteger(report.checked_words) &&
        report.checked_words >= 0 &&
        Number.isInteger(report.skipped_words) &&
        report.skipped_words >= 0 &&
        typeof report.limited === "boolean" &&
        report.issues.every(
            (issue) =>
                issue &&
                typeof issue === "object" &&
                typeof issue.word === "string" &&
                (issue.obvious === undefined || typeof issue.obvious === "boolean") &&
                (issue.reason === undefined || typeof issue.reason === "string") &&
                !!exactCodePointRange(text, issue.start, issue.end, issue.word) &&
                Array.isArray(issue.suggestions) &&
                issue.suggestions.length <= 3 &&
                issue.suggestions.every(
                    (word) => typeof word === "string" && /^[А-Яа-яЁё]{3,32}$/.test(word),
                ),
        )
    );
}
