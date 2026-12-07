import { expect, test } from "bun:test";

import { remainingMoneyCopies } from "../docx-money-review";
import type { DocxReviewProposal } from "../types";

test("remaining money copies use decimal value, currency and compatible role without accepting anything", () => {
    const proposal = (
        id: string,
        canonical: string,
        decision: "accepted" | "pending" | "rejected",
        role = "unit_price",
        currency = "RUB",
    ) =>
        ({
            id,
            label: "amount",
            money_canonical: canonical,
            money_role: role,
            money_currency: currency,
            decision,
        }) as DocxReviewProposal;
    const items = [
        proposal("accepted", "1250.00", "accepted"),
        proposal("repeat", "1250", "rejected"),
        proposal("total", "1250", "pending", "total"),
        proposal("usd", "1250", "pending", "unit_price", "USD"),
        {
            id: "contract",
            label: "passport_ru",
            text: "1250",
            decision: "pending",
        } as DocxReviewProposal,
    ];
    expect(remainingMoneyCopies(items).map((item) => item.id)).toEqual(["repeat"]);
    expect(items[1]!.decision).toBe("rejected");
});
