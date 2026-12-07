import type { DocxReviewProposal } from "./types";

/** Decimal identity without Number/float conversion or changes to source text. */
function valueKey(value: string) {
    const [integer, fraction = ""] = value.split(".");
    const normalized = `${integer.replace(/^(-?)0+(?=\d)/, "$1")}.${fraction.replace(/0+$/, "")}`;
    return normalized === "-0." ? "0." : normalized;
}

export function remainingMoneyCopies(proposals: DocxReviewProposal[]) {
    const accepted = proposals.filter(
        (item) => item.label === "amount" && item.decision === "accepted" && item.money_canonical,
    );
    return proposals.filter(
        (candidate) =>
            candidate.label === "amount" &&
            candidate.decision !== "accepted" &&
            candidate.money_canonical &&
            accepted.some(
                (item) =>
                    valueKey(item.money_canonical!) === valueKey(candidate.money_canonical!) &&
                    item.money_currency === candidate.money_currency &&
                    (item.money_role === candidate.money_role ||
                        !item.money_role ||
                        !candidate.money_role ||
                        item.money_role === "money" ||
                        candidate.money_role === "money"),
            ),
    );
}
