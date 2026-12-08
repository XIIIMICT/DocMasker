import { expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import {
    XlsxMoneyReview,
    moneyPreviewProposal,
    type MoneyReview,
    type MoneyItem,
} from "../xlsx-money-review";

function render(report?: MoneyReview, decisions = {}, busy = false) {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
        <XlsxMoneyReview
            report={report}
            decisions={decisions}
            selectedId={null}
            busy={busy}
            onSelect={() => {}}
            onDecision={() => {}}
        />,
    );
    return host;
}
const item: MoneyItem = {
    id: "money:source:0:A2",
    kind: "amount",
    sheet: "Смета",
    cell: "A2",
    row: 2,
    column: 1,
    text: "1250000",
    start: 0,
    end: 7,
    source_value: "1250000",
    source_type: "n",
    display_value: "1 250",
    number_format: "#,##0,",
    num_fmt_id: 164,
    heading: "Сумма, тыс. руб.",
    unit: "тыс.",
    display_divisor: "1000",
    locale: null,
    normalized_amount: null,
    currency: "RUB",
    role: "line_amount",
    reason: "заголовок денежной колонки",
    hidden: false,
    decision: "pending",
    warnings: ["Масштаб не проверен. Проверьте масштаб"],
};
function report(candidates = [item]): MoneyReview {
    return { source_sha256: "source", candidates, observations: [], coverage: [] };
}

test("manual money is counted as a manual addition without becoming a legacy assignment", () => {
    const manual = moneyPreviewProposal({ ...item, id: "money:manual:source:range" }, "pending");
    expect(manual.origin).toBe("manual");
    expect(manual.assigned).toBe(false);
    expect(manual.decision).toBe("pending");
    expect(moneyPreviewProposal(item, "accepted").origin).toBe("automatic");
});

test("analysis preparation disables acceptance and shows the waiting status", () => {
    const host = render(undefined, {}, true);
    expect(host.querySelector("button")!.disabled).toBe(true);
    expect(host.querySelector("[role=status]")!.textContent).toBe("Готовим анализ сумм…");
});
test("confirmation cannot turn an ambiguous scale into a normalized amount", () => {
    const host = render(report(), { [item.id]: "accepted" });
    expect(host.textContent).toContain("Подтверждена");
    expect(host.textContent).toContain("Нормализованная сумма: не определена");
    expect(host.textContent).toContain("Проверьте масштаб");
    expect(host.textContent).not.toContain("1250000000");
    expect(host.textContent).not.toContain("Формат:");
    expect(host.textContent).not.toContain(item.number_format);
    expect(host.textContent).not.toContain("Локаль:");
});
test("formula cache absence, an error and saved zero stay distinct and unconfirmable", () => {
    const data = report([]);
    data.observations = [
        {
            id: "f1",
            kind: "formula",
            sheet: "Смета",
            cell: "A1",
            cache_status: "missing",
            cached_value: null,
            warnings: [],
        },
        {
            id: "f2",
            kind: "formula",
            sheet: "Смета",
            cell: "A2",
            cache_status: "error",
            cached_value: "#DIV/0!",
            warnings: [],
        },
        {
            id: "f3",
            kind: "formula",
            sheet: "Смета",
            cell: "A3",
            cache_status: "saved",
            cached_value: "0",
            warnings: [],
        },
    ];
    const host = render(data);
    expect(host.textContent).toContain("Сохранённого значения нет");
    expect(host.textContent).toContain("Значение недоступно: #DIV/0!");
    expect(host.textContent).toContain("Сохранённое значение, актуальность не проверена: 0");
    expect(host.querySelectorAll("button").length).toBe(0);
});
