"use client";

import { Dropdown } from "@heroui/react";
import { useMemo } from "react";

import { Button } from "@/shared/ui/button";
import { HoverDropdown } from "@/shared/ui/hover-dropdown";
import { NavArrowDown } from "@/shared/ui/icons";

/** The two app modes, in display order. */
export const MODES = [
    { key: "mask", name: "Маскировка" },
    { key: "unmask", name: "Демаскировка" },
] as const;

export type AppMode = (typeof MODES)[number]["key"];

/**
 * The brand with a mode dropdown. The full mode switch stays visible during
 * document review so the user can change workflows at any step.
 */
export function Brand({
    mode,
    onModeChange,
}: {
    mode: AppMode;
    onModeChange: (mode: AppMode) => void;
}) {
    // Stable identity: an inline `new Set(...)` changes on every render and
    // loops HeroUI's selection sync ("Maximum update depth exceeded").
    const selectedKeys = useMemo(() => new Set([mode]), [mode]);
    const modeName = MODES.find((item) => item.key === mode)?.name ?? MODES[0].name;

    return (
        <div className="brand" aria-label={`Маскировщик документов Каштанка · ${modeName}`}>
            <img className="brand__icon" src="/ruschem_icon.png" alt="Логотип РОСХИМА" />
            <span className="brand__name">
                <span className="brand__descriptor">Маскировщик документов</span>
                <strong>Каштанка</strong>
            </span>
            <img
                className="brand__dog"
                src="/kashtanka-auth.jpg"
                aria-label="Каштанка помогает проверять документы"
                alt="Каштанка среди документов"
            />
            <span className="secret-brand-dog" aria-hidden="true" />
            <HoverDropdown
                className="brand-popover"
                trigger={({ ref, onMouseEnter, onPress }) => (
                    <Button
                        ref={ref}
                        onMouseEnter={onMouseEnter}
                        onPress={onPress}
                        className="shrink-0 max-[40rem]:px-2.5"
                        variant="tertiary"
                        aria-label={`Режим: ${modeName}. Выберите режим`}
                    >
                        <span className="text-muted text-xs max-[40rem]:hidden">Режим</span>
                        {modeName}
                        <NavArrowDown className="text-muted" aria-hidden="true" />
                    </Button>
                )}
                content={
                    <Dropdown.Menu
                        aria-label="Режимы работы"
                        selectedKeys={selectedKeys}
                        selectionMode="single"
                        onSelectionChange={(selection) => {
                            const keys = selection === "all" ? [] : [...selection];
                            const next = MODES.find((item) => item.key === keys[0]);
                            if (next) onModeChange(next.key);
                        }}
                    >
                        {MODES.map((item) => (
                            <Dropdown.Item key={item.key} id={item.key} textValue={item.name}>
                                <Dropdown.ItemIndicator />
                                {item.name}
                            </Dropdown.Item>
                        ))}
                    </Dropdown.Menu>
                }
            />
        </div>
    );
}
