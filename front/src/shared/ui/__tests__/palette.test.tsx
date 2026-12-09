import { afterEach, describe, expect, it, spyOn } from "bun:test";

import { ButtonGroup } from "@heroui/react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { createRef } from "react";

import { Button } from "../button";
import { PaletteChooser, PaletteProvider } from "../palette-provider";
import {
    PALETTE_STORAGE_KEY,
    paletteBootstrap,
    readPalette,
    resolvePalette,
} from "../palette-state";

const localStorage = window.localStorage;

afterEach(() => {
    cleanup();
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
});

describe("palette admission and pre-paint bootstrap", () => {
    it("only admits corporate with an explicit enabled flag", () => {
        expect(resolvePalette(false, "corporate")).toBe("default");
        expect(resolvePalette(true, "corporate")).toBe("corporate");
        expect(resolvePalette(true, "default")).toBe("default");
        for (const value of [null, "", "dark", "light", "unknown"]) {
            expect(resolvePalette(true, value)).toBe("corporate");
            expect(resolvePalette(false, value)).toBe("default");
        }
    });
    it("refuses preseeded corporate before paint when the flag is off", () => {
        localStorage.setItem(PALETTE_STORAGE_KEY, "corporate");
        for (const enabled of [false, true]) {
            new Function("localStorage", "document", paletteBootstrap(enabled))(
                localStorage,
                document,
            );
            expect(document.documentElement.dataset.theme).toBe(enabled ? "corporate" : "default");
        }
    });
    it("falls back safely when storage is denied or corrupt", () => {
        const denied = {
            getItem: () => {
                throw new Error("denied");
            },
        };
        expect(readPalette(true, denied)).toBe("corporate");
        expect(readPalette(false, denied)).toBe("default");
        new Function("localStorage", "document", paletteBootstrap(true))(denied, document);
        expect(document.documentElement.dataset.theme).toBe("corporate");
        expect(readPalette(true, { getItem: () => "not-a-palette" })).toBe("corporate");
    });
});

it("hides the chooser with the flag off even with corporate storage", () => {
    localStorage.setItem(PALETTE_STORAGE_KEY, "corporate");
    const view = render(
        <PaletteProvider enabled={false}>
            <PaletteChooser />
        </PaletteProvider>,
    );
    expect(view.queryByRole("tablist", { name: "Палитра" })).toBeNull();
});

it("persists only palette and preserves child draft while switching", async () => {
    localStorage.setItem("theme", "dark");
    localStorage.setItem(PALETTE_STORAGE_KEY, "default");
    const view = render(
        <PaletteProvider enabled>
            <PaletteChooser />
            <input aria-label="Черновик" defaultValue="Синтетический документ" />
            <Button aria-disabled={true}>Скачать</Button>
        </PaletteProvider>,
    );
    const draft = view.getByRole("textbox");
    fireEvent.click(view.getByRole("tab", { name: "Корпоративная палитра" }));
    await waitFor(() =>
        expect((view.getByRole("button", { name: "Скачать" }) as HTMLButtonElement).disabled).toBe(
            true,
        ),
    );
    expect(view.getByRole("textbox")).toBe(draft);
    expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toBe("corporate");
    expect(localStorage.getItem("theme")).toBe("dark");
    fireEvent.click(view.getByRole("tab", { name: "Текущая палитра" }));
    expect(view.getByRole("textbox")).toBe(draft);
    expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toBe("default");
});

it("retains the legacy aria-disabled presentation in the explicitly current palette", () => {
    localStorage.setItem(PALETTE_STORAGE_KEY, "default");
    const view = render(
        <PaletteProvider enabled>
            <Button aria-disabled={true}>Скачать</Button>
        </PaletteProvider>,
    );
    expect((view.getByRole("button", { name: "Скачать" }) as HTMLButtonElement).disabled).toBe(
        false,
    );
    expect(view.getByRole("button", { name: "Скачать" }).getAttribute("aria-disabled")).toBe(
        "true",
    );
});

it("forwards React 19 refs and preserves inherited ButtonGroup disabled", async () => {
    localStorage.setItem(PALETTE_STORAGE_KEY, "corporate");
    const ref = createRef<HTMLButtonElement>();
    const view = render(
        <PaletteProvider enabled>
            <ButtonGroup isDisabled>
                <Button ref={ref}>Групповое действие</Button>
            </ButtonGroup>
        </PaletteProvider>,
    );
    await waitFor(() => expect(ref.current?.disabled).toBe(true));
    expect(ref.current).toBe(
        view.getByRole("button", { name: "Групповое действие" }) as HTMLButtonElement,
    );
});

it("applies the session palette and retains the draft when persistence fails", async () => {
    localStorage.setItem(PALETTE_STORAGE_KEY, "default");
    const denied = spyOn(window.localStorage, "setItem").mockImplementation(() => {
        throw new Error("denied");
    });
    try {
        const view = render(
            <PaletteProvider enabled>
                <PaletteChooser />
                <input aria-label="Черновик" defaultValue="Не терять" />
            </PaletteProvider>,
        );
        const draft = view.getByRole("textbox");
        fireEvent.click(view.getByRole("tab", { name: "Корпоративная палитра" }));
        await waitFor(() => expect(document.documentElement.dataset.theme).toBe("corporate"));
        expect(view.getByRole("textbox")).toBe(draft);
        expect((draft as HTMLInputElement).value).toBe("Не терять");
    } finally {
        denied.mockRestore();
    }
});
