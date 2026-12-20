import { afterEach, describe, expect, it, mock } from "bun:test";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { ProfileSnapshot } from "@/features/masking-profiles/model";

import type { Decision, OfficeDocument, Proposal } from "../api";
import { OfficeReview } from "../office-review";

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ID = "12345678-1234-4234-8234-123456789abc";
const ORIGINAL_FETCH = globalThis.fetch;
const snapshot: ProfileSnapshot = {
    attribute_ids: ["person"],
    engine_version: "test-engine",
    format: "xlsx",
    profile_id: "public",
    profile_version: 1,
    registry_version: 1,
    schema_version: 1,
    snapshot_id: "a".repeat(64),
};

const proposals: Proposal[] = [
    {
        id: "p1",
        part: "Лист1!A1",
        container_index: 0,
        label: "person",
        text: "Иван Петров",
        start: 0,
        end: 11,
        sheet: "Лист1",
        cell: "A1",
    },
    {
        id: "p2",
        part: "Лист1!B2",
        container_index: 1,
        label: "person",
        text: "Скрытый",
        start: 0,
        end: 7,
        sheet: "Лист1",
        cell: "B2",
        hidden: true,
        formula_target: true,
        rejection_reason: "formula_target",
    },
];

function document(overrides: Partial<OfficeDocument> = {}): OfficeDocument {
    return {
        id: ID,
        kind: "xlsx",
        state: "ready",
        revision: 1,
        review: {
            blocks: [
                {
                    part: "Лист1!A1",
                    category: "cell",
                    container_index: 0,
                    text: "Иван Петров и 😀 Контора",
                    sheet: "Лист1",
                    cell: "A1",
                },
                {
                    part: "Лист1!B2",
                    category: "cell",
                    container_index: 1,
                    text: "Скрытый",
                    sheet: "Лист1",
                    cell: "B2",
                    hidden: true,
                    formula_target: true,
                },
            ],
            proposals,
        },
        decisions: [],
        error_code: null,
        error_detail: null,
        processing: null,
        processing_profile: "basic",
        profile_snapshot: snapshot,
        ...overrides,
    };
}

function setup(doc = document()) {
    const saved: Decision[][] = [];
    const confirmed: boolean[] = [];
    const onClose = mock(() => {});
    const onCancel = mock(async () => {});
    render(
        <OfficeReview
            document={doc}
            busy={false}
            error=""
            onSave={async (decisions) => {
                saved.push(decisions);
            }}
            onConfirm={async (allowNoMatches) => {
                confirmed.push(allowNoMatches);
            }}
            onClose={onClose}
            onCancel={onCancel}
        />,
    );
    return { saved, confirmed, onClose, onCancel };
}

afterEach(() => {
    cleanup();
    globalThis.fetch = ORIGINAL_FETCH;
});

describe("OfficeReview", () => {
    it("shows Excel coordinates, hidden cells, formula dependencies and the refusal reason", () => {
        setup();
        expect(screen.getAllByText(/Иван Петров/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/Лист1 · B2/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/скрытая ячейка/).length).toBeGreaterThan(0);
        expect(screen.getByText("Используется формулой. Маскировка недоступна.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Принять показанные" })).toBeTruthy();
    });

    it("records per-item and bulk decisions, never accepting a formula target in bulk", async () => {
        const { saved } = setup();
        const first = screen.getAllByRole("button", { name: "Принять" })[0];
        expect(first).toBeDefined();
        fireEvent.click(first!);
        await waitFor(() => expect(saved.length).toBe(1));
        expect(saved[0]).toEqual([{ id: "p1", accepted: true }]);
        fireEvent.click(screen.getByRole("button", { name: "Принять показанные" }));
        expect(saved[1]).toEqual([{ id: "p1", accepted: true }]);
        fireEvent.click(screen.getByRole("button", { name: "Отклонить показанные" }));
        expect(saved[2]).toEqual([
            { id: "p1", accepted: false },
            { id: "p2", accepted: false },
        ]);
    });

    it("converts a UTF-16 textarea selection into code-point manual range offsets", async () => {
        const { saved } = setup();
        const area = screen.getByRole("textbox", {
            name: "Текст выбранного фрагмента",
        }) as HTMLTextAreaElement;
        const start = area.value.indexOf("😀");
        act(() => {
            area.setSelectionRange(start, start + 2);
            fireEvent.select(area);
        });
        fireEvent.click(screen.getByRole("button", { name: "Добавить маску" }));
        expect(saved[0]?.[0]).toMatchObject({
            review_kind: "manual",
            start: 14,
            end: 15,
            text: "😀",
            label: "person",
        });
    });

    it("requires an explicit confirmation when nothing matched", async () => {
        const { confirmed } = setup(
            document({ review: { blocks: [], proposals: [] }, decisions: [] }),
        );
        const confirm = screen.getByRole("button", {
            name: "Подтвердить и подготовить документ",
        });
        expect(confirm.hasAttribute("disabled")).toBe(true);
        fireEvent.click(screen.getByRole("checkbox"));
        fireEvent.click(confirm);
        await waitFor(() => expect(confirmed).toEqual([true]));
    });

    it("focuses the heading on entry and closes on Escape", () => {
        const { onClose } = setup();
        const heading = screen.getByRole("heading", { name: "Проверка документа" });
        expect(heading.tabIndex).toBe(-1);
        const region = screen.getByRole("region", { name: "Проверка документа" });
        fireEvent.keyDown(region, { key: "Escape" });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("warns about content removed on confirmation for each format", () => {
        for (const [kind, hint] of [
            ["docx", "комментарии и история изменений"],
            ["rtf", "Растровые изображения будут удалены"],
            ["xlsm", "Макросы будут удалены из результата"],
        ] as const) {
            cleanup();
            setup(document({ kind }));
            expect(screen.getByText(new RegExp(hint))).toBeTruthy();
        }
    });

    it("downloads a paired result and keys with safe names after confirmation", async () => {
        setup(document({ state: "confirmed" }));
        const downloads: string[] = [];
        const originalClick = HTMLAnchorElement.prototype.click;
        const originalCreateObjectURL = URL.createObjectURL;
        const originalRevokeObjectURL = URL.revokeObjectURL;
        HTMLAnchorElement.prototype.click = function () {
            downloads.push(this.download);
        };
        URL.createObjectURL = mock(() => "blob:synthetic");
        URL.revokeObjectURL = mock(() => {});
        globalThis.fetch = mock(async () => new Response("bytes")) as unknown as typeof fetch;
        try {
            fireEvent.click(screen.getByRole("button", { name: "Скачать документ" }));
            fireEvent.click(screen.getByRole("button", { name: "Скачать ключи" }));
            await waitFor(() => expect(downloads.length).toBe(2));
        } finally {
            HTMLAnchorElement.prototype.click = originalClick;
            URL.createObjectURL = originalCreateObjectURL;
            URL.revokeObjectURL = originalRevokeObjectURL;
        }
        expect(downloads).toEqual(["документ (замаскированный).xlsx", "ключи демаскировки.yaml"]);
        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    });

    it("filters proposals by search and keeps bulk actions limited to visible items", () => {
        const { saved } = setup();
        const search = screen.getByLabelText("Поиск по документу");
        fireEvent.change(search, { target: { value: "B2" } });
        const pane = screen.getByRole("region", { name: "Найденные фрагменты" });
        expect(within(pane).getAllByRole("button", { name: "Принять" })).toHaveLength(1);
        fireEvent.click(screen.getByRole("button", { name: "Принять показанные" }));
        // The only visible item is a formula target: bulk accept must skip it.
        expect(saved[0]).toEqual([]);
    });
});
