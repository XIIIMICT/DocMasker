import { afterEach, expect, it, spyOn } from "bun:test";

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";

import { Button } from "../button";
import { PaletteChooser, PaletteProvider } from "../palette-provider";
import { PALETTE_STORAGE_KEY } from "../palette-state";
import { LoginMascot, SecretProvider } from "../secret-provider";
import { advanceSecret, readSecret, SECRET_STORAGE_KEY, secretBootstrap } from "../secret-state";

const localStorage = window.localStorage;

afterEach(() => {
    cleanup();
    localStorage.clear();
    delete document.documentElement.dataset.secret;
    delete document.documentElement.dataset.theme;
});

it("admits only a deliberate saved on value and bootstraps before paint", () => {
    for (const value of [null, "", "off", "true", "corrupt", "on"]) {
        const storage = { getItem: () => value };
        expect(readSecret(storage)).toBe(value === "on");
        new Function("localStorage", "document", secretBootstrap())(storage, document);
        expect(document.documentElement.dataset.secret).toBe(value === "on" ? "on" : "off");
    }
    const denied = {
        getItem: () => {
            throw new Error("denied");
        },
    };
    expect(readSecret(denied)).toBe(false);
    new Function("localStorage", "document", secretBootstrap())(denied, document);
    expect(document.documentElement.dataset.secret).toBe("off");
});

it("requires exactly seven activations, resets on trigger, long pause or clock reversal", () => {
    let sequence = { count: 0, last: 0 };
    for (let n = 1; n <= 7; n++) {
        const next = advanceSecret(sequence, n * 100);
        expect(next.enabled).toBe(n === 7);
        sequence = next.sequence;
    }
    expect(sequence.count).toBe(0);
    expect(advanceSecret({ count: 6, last: 100 }, 6000).sequence.count).toBe(1);
    expect(advanceSecret({ count: 6, last: 100 }, 99).sequence.count).toBe(1);
});

it("keeps ordinary palette, draft, component identity, decisions and disabled semantics on exit", async () => {
    localStorage.setItem(PALETTE_STORAGE_KEY, "default");
    let mounts = 0;
    function Workflow() {
        const [accepted, setAccepted] = useState(false);
        useEffect(() => {
            mounts++;
        }, []);
        return (
            <>
                <input aria-label="Черновик" defaultValue="Документ" />
                <button onClick={() => setAccepted(true)}>
                    {accepted ? "Принято" : "Принять"}
                </button>
                <Button aria-disabled="true">Экспорт</Button>
            </>
        );
    }
    const view = render(
        <PaletteProvider enabled>
            <SecretProvider>
                <LoginMascot />
                <PaletteChooser />
                <Workflow />
            </SecretProvider>
        </PaletteProvider>,
    );
    const draft = view.getByRole("textbox");
    fireEvent.change(draft, { target: { value: "Сохранить документ и решение" } });
    fireEvent.click(view.getByRole("button", { name: "Принять" }));
    const dog = view.getByRole("button", { name: "Каштанка среди документов" });
    fireEvent.click(dog, { button: 2 });
    for (let i = 0; i < 6; i++) fireEvent.click(dog);
    expect(view.queryByRole("button", { name: "Обычный режим" })).toBeNull();
    fireEvent.click(dog);
    await waitFor(() => expect(document.documentElement.dataset.secret).toBe("on"));
    expect((view.getByRole("button", { name: "Экспорт" }) as HTMLButtonElement).disabled).toBe(
        true,
    );
    expect(localStorage.getItem(SECRET_STORAGE_KEY)).toBe("on");
    expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toBe("default");
    fireEvent.click(view.getByRole("button", { name: "Обычный режим" }));
    expect(document.documentElement.dataset.secret).toBe("off");
    expect(view.getByRole("textbox")).toBe(draft);
    expect((draft as HTMLInputElement).value).toBe("Сохранить документ и решение");
    expect(view.getByRole("button", { name: "Принято" })).toBeTruthy();
    expect(mounts).toBe(1);
    expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toBe("default");
    for (let i = 0; i < 6; i++) fireEvent.click(dog);
    expect(document.documentElement.dataset.secret).toBe("off");
});

it("supports page-only entry/exit when storage writes are blocked, independently of palette flag", async () => {
    const denied = spyOn(window.localStorage, "setItem").mockImplementation(() => {
        throw new Error("denied");
    });
    try {
        const view = render(
            <PaletteProvider enabled={false}>
                <SecretProvider>
                    <LoginMascot />
                    <PaletteChooser />
                </SecretProvider>
            </PaletteProvider>,
        );
        for (let i = 0; i < 7; i++)
            fireEvent.click(view.getByRole("button", { name: "Каштанка среди документов" }));
        await waitFor(() => expect(document.documentElement.dataset.secret).toBe("on"));
        fireEvent.click(view.getByRole("button", { name: "Обычный режим" }));
        expect(document.documentElement.dataset.secret).toBe("off");
        expect(view.queryByRole("tablist", { name: "Палитра" })).toBeNull();
    } finally {
        denied.mockRestore();
    }
});
