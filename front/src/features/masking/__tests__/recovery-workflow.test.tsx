import { afterEach, expect, test } from "bun:test";

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

import { useMaskerWorkflow } from "../use-masker-workflow";

afterEach(() => {
    cleanup();
    window.localStorage.clear();
    window.sessionStorage.clear();
});
const document = (name = "different.docx") =>
    new File([new Uint8Array([0x50, 0x4b, 3, 4, 0])], name);
const yaml = () => new File(["Организации:\n  - Учебная организация\n"], "keys.yml");
type Hook = ReturnType<typeof renderHook<ReturnType<typeof useMaskerWorkflow>, unknown>>;
function begin() {
    const hook = renderHook(useMaskerWorkflow);
    act(() => hook.result.current.onModeChange("unmask"));
    return hook;
}
async function select(hook: Hook, files: File[]) {
    await act(async () =>
        hook.result.current.onFileSelected({
            target: { files, value: "synthetic" },
        } as unknown as React.ChangeEvent<HTMLInputElement>),
    );
    await waitFor(() => expect(hook.result.current.selectingFiles).toBe(false));
}

test("one pair selection is atomic and keeps the separate masking draft", async () => {
    const hook = renderHook(useMaskerWorkflow);
    act(() => hook.result.current.onTextChange("Учебный черновик"));
    act(() => hook.result.current.onModeChange("unmask"));
    const file = document();
    await select(hook, [file, yaml()]);
    expect(hook.result.current.selectedFile).toBe(file);
    expect(hook.result.current.unmaskEnabled).toBe(true);
    expect(hook.result.current.recoveryDraft.recoveryKeysFile?.name).toBe("keys.yml");
    act(() => hook.result.current.onModeChange("mask"));
    expect(hook.result.current.input).toBe("Учебный черновик");
    act(() => hook.result.current.onModeChange("unmask"));
    expect(hook.result.current.selectedFile).toBe(file);
});

for (const order of ["document-first", "keys-first"])
    test(`single counterpart staging supports ${order} without old keys`, async () => {
        const hook = begin();
        const file = document();
        const stages = order === "document-first" ? [[file], [yaml()]] : [[yaml()], [file]];
        await select(hook, stages[0]!);
        expect(hook.result.current.unmaskEnabled).toBe(false);
        await select(hook, stages[1]!);
        expect(hook.result.current.selectedFile).toBe(file);
        expect(hook.result.current.unmaskEnabled).toBe(true);
    });

test("incomplete, invalid and ambiguous replacement preserves a complete recovery draft", async () => {
    const hook = begin();
    const source = document();
    await select(hook, [source, yaml()]);
    act(() => hook.result.current.update({ restored: "old result" }));
    const before = hook.result.current.demaskKeys;
    for (const files of [
        [document("new.xlsx")],
        [document("one.docx"), document("two.xlsx")],
        [new File(["broken"], "bad.zip")],
        [document("new.xlsx"), new File(["broken"], "bad.yaml")],
    ]) {
        await select(hook, files);
        expect(hook.result.current.selectedFile).toBe(source);
        expect(hook.result.current.demaskKeys).toBe(before);
        expect(hook.result.current.restored).toBe("old result");
        expect(hook.result.current.error).not.toBeNull();
    }
    await select(hook, [document("replacement.xlsx"), yaml()]);
    expect(hook.result.current.restored).toBe("");
    expect(hook.result.current.selectedFile?.name).toBe("replacement.xlsx");
});

test("YAML upload supplements pasted text without turning it into file mode", async () => {
    const hook = begin();
    act(() => hook.result.current.onTextChange("[ORGANIZATION_1]"));
    await select(hook, [yaml()]);
    expect(hook.result.current.input).toBe("[ORGANIZATION_1]");
    expect(hook.result.current.inFileMode).toBe(false);
    expect(hook.result.current.unmaskEnabled).toBe(true);
});

test("busy file drop is consumed with a visible refusal and never changes the source", () => {
    const hook = begin();
    act(() => hook.result.current.update({ busy: true, input: "kept" }));
    let prevented = false;
    let stopped = false;
    act(() =>
        hook.result.current.drag.onDrop({
            preventDefault() {
                prevented = true;
            },
            stopPropagation() {
                stopped = true;
            },
            dataTransfer: { types: ["Files"], files: [document(), yaml()] },
        } as unknown as React.DragEvent<HTMLDivElement>),
    );
    expect(prevented).toBe(true);
    expect(stopped).toBe(true);
    expect(hook.result.current.input).toBe("kept");
    expect(hook.result.current.error).toContain("Дождитесь");
});

test("reset invalidates an in-flight key read rather than applying a stale pair", async () => {
    const hook = begin();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const key = yaml();
    key.text = async () => {
        await gate;
        return "Организации:\n  - Учебная организация\n";
    };
    act(() =>
        hook.result.current.onFileSelected({
            target: { files: [document(), key] },
        } as unknown as React.ChangeEvent<HTMLInputElement>),
    );
    await waitFor(() => expect(hook.result.current.selectingFiles).toBe(true));
    act(() => hook.result.current.onRecoveryReset());
    await act(async () => {
        release();
        await gate;
    });
    expect(hook.result.current.selectedFile).toBeNull();
    expect(hook.result.current.demaskKeys).toBe("");
});
