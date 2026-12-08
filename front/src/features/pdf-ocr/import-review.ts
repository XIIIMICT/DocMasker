import type { ManualMoneySelection, MoneyItem } from "@/features/masking/xlsx-money-review";
import type { ReviewResponse } from "@/features/masking/xlsx-review-data";

/** Only the source-bound pending money portion of a PDF conversion handoff. */
export type PdfMoneyHints = {
    version: 1;
    source_sha256: string;
    money_review: {
        source_sha256: string;
        manual: ManualMoneySelection[];
        decisions: { id: string; decision: "pending" }[];
    };
    candidates: MoneyItem[];
};

/** Import proposals, never acceptance. Export still revalidates every selection. */
export function mergePdfMoneyHints(
    data: ReviewResponse,
    hints: PdfMoneyHints | undefined,
    includeAmounts: boolean,
): { review: ReviewResponse; manual: Record<string, ManualMoneySelection> } {
    if (!includeAmounts || !hints) return { review: data, manual: {} };
    const money = data.money_review;
    if (
        !money ||
        hints.version !== 1 ||
        hints.source_sha256 !== money.source_sha256 ||
        hints.money_review.source_sha256 !== money.source_sha256 ||
        hints.candidates.length > 1000 ||
        hints.candidates.length !== hints.money_review.manual.length ||
        hints.candidates.length !== hints.money_review.decisions.length
    )
        throw new Error("Подсказки PDF относятся к другой книге. Загрузите исходный PDF заново.");
    const existing = new Set(money.candidates.map((item) => item.id));
    const seen = new Set<string>();
    const candidates: MoneyItem[] = [];
    const manual: Record<string, ManualMoneySelection> = {};
    for (const [index, item] of hints.candidates.entries()) {
        const selection = hints.money_review.manual[index];
        const decision = hints.money_review.decisions[index];
        if (
            !item.id.startsWith("money:manual:") ||
            seen.has(item.id) ||
            item.decision !== "pending" ||
            decision.id !== item.id ||
            decision.decision !== "pending" ||
            selection.sheet !== item.sheet ||
            selection.row !== item.row ||
            selection.column !== item.column ||
            selection.value !== item.source_value ||
            selection.start !== item.start ||
            selection.end !== item.end
        )
            throw new Error(
                "Некорректная привязка подсказки PDF к ячейке. Повторите распознавание.",
            );
        seen.add(item.id);
        if (existing.has(item.id)) continue;
        candidates.push({ ...item, decision: "pending" });
        manual[item.id] = selection;
    }
    return {
        review: {
            ...data,
            money_review: { ...money, candidates: [...money.candidates, ...candidates] },
        },
        manual,
    };
}
