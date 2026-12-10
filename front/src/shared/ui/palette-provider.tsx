"use client";

import { Tabs } from "@heroui/react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { PALETTE_STORAGE_KEY, readPalette, type Palette } from "./palette-state";
import { SecretExit, useSecret } from "./secret-provider";

const PaletteContext = createContext({
    enabled: false,
    palette: "default" as Palette,
    setPalette: (_palette: Palette) => {},
});

export function PaletteProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
    const [palette, update] = useState<Palette>("default");
    useEffect(() => {
        update(readPalette(enabled, { getItem: (key) => window.localStorage.getItem(key) }));
    }, [enabled]);
    function setPalette(value: Palette) {
        const next = enabled ? value : "default";
        document.documentElement.dataset.theme = next;
        update(next);
        try {
            window.localStorage.setItem(PALETTE_STORAGE_KEY, next);
        } catch {
            /* Session selection still works without browser storage. */
        }
    }
    return (
        <PaletteContext.Provider value={{ enabled, palette, setPalette }}>
            {children}
        </PaletteContext.Provider>
    );
}

export const usePalette = () => useContext(PaletteContext);

/** Same compact icon-tab language as the independent appearance switcher. */
export function PaletteChooser() {
    const { enabled, palette, setPalette } = usePalette();
    const { active } = useSecret();
    if (active) return <SecretExit />;
    if (!enabled) return null;
    return (
        <Tabs
            className="theme-tabs palette-tabs"
            selectedKey={palette}
            onSelectionChange={(key) => setPalette(key === "corporate" ? "corporate" : "default")}
        >
            <Tabs.List aria-label="Палитра">
                {(
                    [
                        { id: "default", label: "Текущая" },
                        { id: "corporate", label: "Корпоративная" },
                    ] as const
                ).map((option) => (
                    <Tabs.Tab id={option.id} key={option.id} aria-label={`${option.label} палитра`}>
                        <span className="theme-tabs__icon" title={option.label}>
                            <svg
                                viewBox="0 0 24 24"
                                fill="none"
                                aria-hidden="true"
                                className={`palette-icon palette-icon--${option.id}`}
                            >
                                {option.id === "default" ? (
                                    <>
                                        <circle
                                            cx="12"
                                            cy="12"
                                            r="9"
                                            stroke="currentColor"
                                            strokeWidth="1.5"
                                        />
                                        <circle
                                            cx="8"
                                            cy="9"
                                            r="2"
                                            className="palette-icon__current"
                                        />
                                        <circle cx="15" cy="8" r="2" fill="currentColor" />
                                        <circle cx="8" cy="16" r="2" fill="currentColor" />
                                    </>
                                ) : (
                                    <>
                                        <rect
                                            x="3"
                                            y="3"
                                            width="18"
                                            height="18"
                                            rx="4"
                                            stroke="currentColor"
                                            strokeWidth="1.5"
                                        />
                                        <path
                                            d="M4 10h16V7a3 3 0 0 0-3-3H7a3 3 0 0 0-3 3Z"
                                            className="palette-icon__corporate"
                                        />
                                        <path
                                            d="m7 15 3 3 7-6"
                                            className="palette-icon__green"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                        />
                                    </>
                                )}
                            </svg>
                        </span>

                        <Tabs.Indicator />
                    </Tabs.Tab>
                ))}
            </Tabs.List>
        </Tabs>
    );
}
