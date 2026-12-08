import { afterEach, expect, test } from "bun:test";

import { act, cleanup, render, waitFor } from "@testing-library/react";

import { OcrSpelling } from "./ocr-spelling";

const originalFetch = globalThis.fetch;
afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
});

test("opt-in auto correction changes only obvious words once and leaves the draft unaccepted", async () => {
    const text = "догов0р; Колнчество; 1 25O руб. НДС 2O% № А0-1250 КУЧУКСУЛЬФАТ";
    globalThis.fetch = (async () =>
        Response.json({
            issues: [
                { start: 0, end: 7, word: "догов0р", suggestions: ["договор"], obvious: true },
                {
                    start: 9,
                    end: 19,
                    word: "Колнчество",
                    suggestions: ["Количество"],
                    obvious: false,
                },
            ],
            checked_words: 2,
            skipped_words: 5,
            limited: false,
        })) as unknown as typeof fetch;
    const edits: [string, boolean | undefined][] = [];
    const onEdit = (value: string, automatic?: boolean) => edits.push([value, automatic]);
    const view = render(<OcrSpelling text={text} busy={false} onEdit={onEdit} />);
    await waitFor(() =>
        expect(view.getByRole("status").textContent).toContain("Найдено предложений: 2"),
    );
    expect(edits).toEqual([]);
    view.rerender(<OcrSpelling text={text} busy={false} autoApply onEdit={onEdit} />);
    await waitFor(() => expect(edits).toEqual([[text.replace("догов0р", "договор"), true]]));
    view.rerender(
        <OcrSpelling
            text={text}
            busy={false}
            autoApply
            onEdit={(value, automatic) => onEdit(value, automatic)}
        />,
    );
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(edits).toHaveLength(1);
});

test.each(["limited", "dictionary", "ambiguous"])(
    "auto correction refuses %s proposals",
    async (kind) => {
        globalThis.fetch = (async () =>
            Response.json({
                issues: [
                    {
                        start: 0,
                        end: 7,
                        word: "догов0р",
                        suggestions: kind === "ambiguous" ? ["договор", "договоры"] : ["договор"],
                        obvious: kind !== "dictionary",
                    },
                ],
                checked_words: 1,
                skipped_words: 0,
                limited: kind === "limited",
            })) as unknown as typeof fetch;
        const edits: string[] = [];
        const view = render(
            <OcrSpelling
                text="догов0р"
                busy={false}
                autoApply
                onEdit={(value) => edits.push(value)}
            />,
        );
        await waitFor(() =>
            expect(view.getByRole("status").textContent).toContain("Найдено предложений: 1"),
        );
        expect(edits).toEqual([]);
    },
);

test("automatic check exposes suggestions and failures without opening the popover", async () => {
    globalThis.fetch = (async () =>
        Response.json({
            issues: [{ start: 0, end: 10, word: "Колнчество", suggestions: ["Количество"] }],
            checked_words: 1,
            skipped_words: 0,
            limited: false,
        })) as unknown as typeof fetch;
    const edits: string[] = [];
    const view = render(
        <OcrSpelling text="Колнчество" busy={false} onEdit={(value) => edits.push(value)} />,
    );
    await waitFor(() =>
        expect(view.getByRole("status").textContent).toContain("Найдено предложений: 1"),
    );
    expect(edits).toEqual([]);
    globalThis.fetch = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
    view.rerender(<OcrSpelling text="договр" busy={false} onEdit={(value) => edits.push(value)} />);
    await waitFor(() => expect(view.getByRole("status").textContent).toContain("недоступна"));
    expect(edits).toEqual([]);
});

test("late spelling response cannot overwrite the next structural cell, even with equal text", async () => {
    let release!: (response: Response) => void;
    let firstSignal: AbortSignal | undefined;
    const report = {
        issues: [{ start: 0, end: 10, word: "Колнчество", suggestions: ["Количество"] }],
        checked_words: 1,
        skipped_words: 0,
        limited: false,
    };
    let calls = 0;
    globalThis.fetch = (async (_input, options) => {
        calls++;
        if (calls === 1) {
            firstSignal = options?.signal as AbortSignal;
            return new Promise<Response>((resolve) => {
                release = resolve;
            });
        }
        return Response.json(report);
    }) as typeof fetch;
    const edits: string[] = [];
    const view = render(
        <OcrSpelling
            key="page1:A1"
            text="Колнчество"
            busy={false}
            onEdit={(value) => edits.push(value)}
        />,
    );
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(calls).toBe(1);
    view.rerender(
        <OcrSpelling
            key="page1:B1"
            text="Колнчество"
            busy={false}
            onEdit={(value) => edits.push(value)}
        />,
    );
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 450));
    });
    await waitFor(() =>
        expect(view.getByRole("button", { name: "Проверка орфографии" }).textContent).toContain(
            "· 1",
        ),
    );
    expect(firstSignal?.aborted).toBe(true);
    await act(async () => {
        release(Response.json({ ...report, issues: [...report.issues, ...report.issues] }));
    });
    expect(view.getByRole("button", { name: "Проверка орфографии" }).textContent).toContain("· 1");
    expect(edits).toEqual([]);
});
