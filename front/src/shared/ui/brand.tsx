"use client";

import { Button, Dropdown } from "@heroui/react";
import { MoreHoriz } from "iconoir-react";
import { useMemo } from "react";

import { HoverDropdown } from "@/shared/ui/hover-dropdown";

/** The two app modes, in display order. */
export const MODES = [
    { key: "mask", name: "Маскировка" },
    { key: "unmask", name: "Демаскировка" },
] as const;

export type AppMode = (typeof MODES)[number]["key"];

/**
 * The brand with a mode dropdown. In the compact review header the trigger is
 * icon-only; the mode names remain inside the accessible menu.
 */
export function Brand({
    mode,
    onModeChange,
    reviewLayout = false,
}: {
    mode: AppMode;
    onModeChange: (mode: AppMode) => void;
    reviewLayout?: boolean;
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
                src="/kashtanka-logo.png"
                aria-label="Рыжая собачка Каштанка роняет каштаны"
                alt="Логотип Каштанки: рыжая собачка с каштанами"
            />
            <HoverDropdown
                className="brand-popover"
                trigger={({ ref, onMouseEnter, onPress }) => (
                    <Button
                        ref={ref}
                        onMouseEnter={onMouseEnter}
                        onPress={onPress}
                        className={`brand__edition brand__edition--button${reviewLayout ? " brand__edition--compact" : ""}`}
                        variant="ghost"
                        aria-label={`Режим: ${modeName}. Выберите режим`}
                    >
                        {reviewLayout ? <MoreHoriz aria-hidden="true" /> : modeName}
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
