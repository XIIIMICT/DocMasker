import { afterEach, expect, spyOn, test } from "bun:test";

import { act, cleanup, renderHook } from "@testing-library/react";

import { DOCX_MIME, XLSX_MIME, type DocxReviewProposal } from "../types";
import { useMaskerWorkflow } from "../use-masker-workflow";

afterEach(() => {
    cleanup();
    window.localStorage.clear();
    window.sessionStorage.clear();
});

function choose(
    hook: ReturnType<typeof renderHook<ReturnType<typeof useMaskerWorkflow>, unknown>>,
    file: File,
) {
    act(() =>
        hook.result.current.onFileSelected({
            target: { files: [file] },
        } as unknown as React.ChangeEvent<HTMLInputElement>),
    );
}

for (const [extension, mime] of [
    ["docx", DOCX_MIME],
    ["xlsx", XLSX_MIME],
] as const) {
    test(`shared picker and drop route ${extension} without carrying source decisions`, () => {
        const hook = renderHook(useMaskerWorkflow);
        act(() =>
            hook.result.current.update({ keys: "previous", restored: "previous", input: "draft" }),
        );
        const file = new File(["synthetic"], `synthetic.${extension}`, { type: mime });
        choose(hook, file);
        expect(hook.result.current.selectedFile).toBe(file);
        expect(hook.result.current.keys).toBe("");
        expect(hook.result.current.restored).toBe("");
        expect(hook.result.current.docxReview?.loaded ?? null).toBe(
            extension === "docx" ? false : null,
        );
        const replacement = new File(["other"], `replacement.${extension}`, { type: mime });
        act(() =>
            hook.result.current.drag.onDrop({
                preventDefault() {},
                dataTransfer: { files: [replacement] },
            } as unknown as React.DragEvent<HTMLDivElement>),
        );
        expect(hook.result.current.selectedFile).toBe(replacement);
        expect(hook.result.current.docxReview?.proposals ?? []).toEqual([]);
    });
}

test("unsupported upload preserves a valid source and existing decisions", () => {
    const hook = renderHook(useMaskerWorkflow);
    const source = new File(["synthetic"], "synthetic.docx");
    choose(hook, source);
    const review = { loaded: true, proposals: [], selectedId: null, filter: "all" };
    act(() => hook.result.current.update({ docxReview: review, keys: "saved", result: "saved" }));
    choose(hook, new File(["unsupported"], "unsupported.xlsm"));
    expect(hook.result.current.selectedFile).toBe(source);
    expect(hook.result.current.docxReview).toBe(review);
    expect(hook.result.current.keys).toBe("saved");
    expect(hook.result.current.error).toContain(".xlsx");
});

test("converted Office import preserves the separate demasking draft", () => {
    const hook = renderHook(useMaskerWorkflow);
    act(() => hook.result.current.onModeChange("unmask"));
    act(() => hook.result.current.update({ input: "demasking draft", demaskKeys: "own keys" }));
    const source = new File(["synthetic"], "converted.xlsx");
    act(() => hook.result.current.importMaskingFile(source));
    expect(hook.result.current.input).toBe("demasking draft");
    expect(hook.result.current.demaskKeys).toBe("own keys");
    act(() => hook.result.current.onModeChange("mask"));
    expect(hook.result.current.selectedFile).toBe(source);
    expect(hook.result.current.keys).toBe("");
    act(() => hook.result.current.onModeChange("unmask"));
    expect(hook.result.current.input).toBe("demasking draft");
});

test("unreadable text upload leaves the valid draft intact", async () => {
    const hook = renderHook(useMaskerWorkflow);
    act(() => hook.result.current.update({ input: "valid draft", keys: "saved", result: "saved" }));
    const file = new File(["synthetic"], "broken.txt");
    file.arrayBuffer = () => Promise.reject(new Error("synthetic failure"));
    await act(async () => choose(hook, file));
    expect(hook.result.current.input).toBe("valid draft");
    expect(hook.result.current.keys).toBe("saved");
    expect(hook.result.current.result).toBe("saved");
    expect(hook.result.current.error).toBe("Не удалось прочитать текстовый файл.");
});

test("successful text upload replaces Office source and drops its decisions", async () => {
    const hook = renderHook(useMaskerWorkflow);
    choose(hook, new File(["synthetic"], "old.docx"));
    act(() => hook.result.current.update({ keys: "previous keys", result: "previous result" }));
    await act(async () =>
        choose(hook, new File(["Учебный текст"], "synthetic.txt", { type: "text/plain" })),
    );
    expect(hook.result.current.input).toBe("Учебный текст");
    expect(hook.result.current.selectedFile).toBeNull();
    expect(hook.result.current.docxReview).toBeNull();
    expect(hook.result.current.keys).toBe("");
    expect(hook.result.current.result).toBe("");
});

test("switching source after grouped entity and independent amount decisions clears the review", async () => {
    const hook = renderHook(useMaskerWorkflow);
    choose(hook, new File(["synthetic"], "first.docx"));
    const proposal = (id: string, label: string, container: number): DocxReviewProposal => ({
        id,
        label,
        text: "Учебный",
        container_text: "Учебный пример",
        start: 0,
        end: 7,
        part: "word/document.xml",
        container_index: container,
        category: "entity",
        paragraph_index: container,
        node_ranges: [],
        decision: "pending",
        editing: false,
    });
    act(() =>
        hook.result.current.update({
            docxReview: {
                loaded: true,
                selectedId: "org1",
                filter: "all",

                proposals: [
                    proposal("org1", "organization", 0),
                    proposal("org2", "organization", 1),
                    proposal("amount1", "amount", 2),
                    proposal("amount2", "amount", 3),
                ],
            },
        }),
    );
    act(() => hook.result.current.onReviewEdit("org1"));
    expect(hook.result.current.docxReview?.proposals[0]?.editing).toBe(true);
    act(() => hook.result.current.onReviewSelect("org2"));
    expect(hook.result.current.docxReview?.proposals.every((p) => !p.editing)).toBe(true);
    await act(async () => hook.result.current.onReviewDecision("org1", "accepted", "amount1"));
    expect(hook.result.current.docxReview?.proposals.map((p) => p.decision)).toEqual([
        "accepted",
        "accepted",
        "pending",
        "pending",
    ]);
    await act(async () => hook.result.current.onReviewDecision("amount1", "rejected"));
    expect(hook.result.current.docxReview?.proposals[3]?.decision).toBe("pending");
    act(() => hook.result.current.onReviewRange("org1", 0, 14));
    expect(hook.result.current.docxReview?.proposals[0]?.decision).toBe("pending");
    expect(hook.result.current.docxReview?.proposals[0]?.text).toBe("Учебный пример");
    act(() => hook.result.current.onReviewLabelChange("org1", "person"));
    expect(hook.result.current.docxReview?.proposals[1]?.label).toBe("person");
    act(() => hook.result.current.onReviewFilter("person"));
    act(() => hook.result.current.onReviewAcceptVisible());
    expect(hook.result.current.docxReview?.proposals[0]?.decision).toBe("accepted");
    choose(hook, new File(["synthetic"], "second.xlsx"));
    expect(hook.result.current.docxReview).toBeNull();
    expect(hook.result.current.keys).toBe("");
    choose(hook, new File(["synthetic"], "third.docx"));
    expect(hook.result.current.docxReview?.proposals).toEqual([]);
    act(() => hook.result.current.onReviewTypesChange(["amount"]));
    expect(hook.result.current.docxReview?.selectedTypes).toEqual(["amount"]);
    act(() => hook.result.current.onReviewExit());
    expect(hook.result.current.selectedFile).toBeNull();
});

test("text input still masks, supports corrections and restores after an Office source", async () => {
    const fetch = spyOn(globalThis, "fetch");
    try {
        const hook = renderHook(useMaskerWorkflow);
        choose(hook, new File(["synthetic"], "first.docx"));
        act(() => hook.result.current.onTextChange("Учебный пример"));
        expect(hook.result.current.selectedFile).toBeNull();
        fetch.mockResolvedValueOnce(
            Response.json({
                text: "[ORGANIZATION_1] пример",
                keys: "Организации:\n  - Учебный\n",
                stats: { total: 1, by_label: { org: 1 } },
            }),
        );
        await act(async () => hook.result.current.handleMask());
        expect(hook.result.current.result).toBe("[ORGANIZATION_1] пример");
        expect(hook.result.current.busy).toBe(false);
        const id = hook.result.current.corrections![0]!.id;
        act(() => hook.result.current.onSelectEntity(id));
        act(() => hook.result.current.onInputSelect(8, 14));
        act(() => hook.result.current.onApplySelection(id));
        expect(hook.result.current.corrections![0]!.value).toBe("пример");
        act(() => hook.result.current.onChangeRange(id, 0, 7));
        act(() => hook.result.current.onChangeEntityLabel(id, "person"));
        expect(hook.result.current.keys).toContain("Физлица:");
        act(() => hook.result.current.onRemoveEntity(id));
        expect(hook.result.current.result).toBe("Учебный пример");
        act(() => hook.result.current.onAddEntity("organization"));
        expect(hook.result.current.corrections).toHaveLength(1);
        act(() => hook.result.current.onResetCorrections());
        expect(hook.result.current.result).toBe("[ORGANIZATION_1] пример");
        act(() => hook.result.current.onModeChange("unmask"));
        act(() =>
            hook.result.current.update({
                input: "[ORGANIZATION_1] пример",
                demaskKeys: "Организации:\n  - Учебный\n",
            }),
        );
        fetch.mockResolvedValueOnce(Response.json({ text: "Учебный пример" }));
        await act(async () => hook.result.current.handleUnmask());
        expect(hook.result.current.restored).toBe("Учебный пример");
        act(() => hook.result.current.onModeChange("mask"));
        expect(hook.result.current.result).toBe("[ORGANIZATION_1] пример");
    } finally {
        fetch.mockRestore();
    }
});

test("text request errors remain local to the active draft", async () => {
    const fetch = spyOn(globalThis, "fetch");
    try {
        const hook = renderHook(useMaskerWorkflow);
        act(() => hook.result.current.onTextChange("Учебный текст"));
        fetch.mockResolvedValueOnce(Response.json({ detail: "Учебная ошибка" }, { status: 422 }));
        await act(async () => hook.result.current.handleMask());
        expect(hook.result.current.error).toBe("Учебная ошибка");
        expect(hook.result.current.input).toBe("Учебный текст");
        act(() => hook.result.current.onModeChange("unmask"));
        act(() =>
            hook.result.current.update({
                input: "[ORGANIZATION_1]",
                demaskKeys: "Организации:\n  - Учебный\n",
            }),
        );
        fetch.mockResolvedValueOnce(new Response("invalid", { status: 500 }));
        await act(async () => hook.result.current.handleUnmask());
        expect(hook.result.current.error).toBe("Ошибка сервера (500).");
        expect(hook.result.current.busy).toBe(false);
    } finally {
        fetch.mockRestore();
    }
});
