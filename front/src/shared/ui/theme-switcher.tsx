"use client";

import { Tabs, Tooltip } from "@heroui/react";
import { Computer, HalfMoon, SunLight } from "iconoir-react";

import type { ThemePreference } from "@/shared/theme-preference";

/** The three persisted theme preferences and their compact header icons. */
export const THEME_OPTIONS = [
    { id: "system", label: "Системная", Icon: Computer },
    { id: "light", label: "Светлая", Icon: SunLight },
    { id: "dark", label: "Тёмная", Icon: HalfMoon },
] as const satisfies ReadonlyArray<{
    id: ThemePreference;
    label: string;
    Icon: typeof Computer;
}>;

export function ThemeSwitcher({
    isDisabled = false,
    onThemeChange,
    theme,
}: {
    isDisabled?: boolean;
    onThemeChange: (theme: ThemePreference) => void;
    theme: ThemePreference;
}) {
    return (
        <Tabs
            className="theme-tabs"
            selectedKey={theme}
            onSelectionChange={(key) => {
                const next = THEME_OPTIONS.find((option) => option.id === String(key));
                if (next) onThemeChange(next.id);
            }}
        >
            <Tabs.List aria-label="Тема оформления">
                {THEME_OPTIONS.map((option) => (
                    <Tabs.Tab
                        aria-label={option.label}
                        id={option.id}
                        isDisabled={isDisabled}
                        key={option.id}
                    >
                        <Tooltip delay={150}>
                            <Tooltip.Trigger
                                className="theme-tabs__icon"
                                role="presentation"
                                tabIndex={-1}
                            >
                                <option.Icon aria-hidden="true" />
                            </Tooltip.Trigger>
                            <Tooltip.Content showArrow placement="bottom">
                                <Tooltip.Arrow />
                                {option.label}
                            </Tooltip.Content>
                        </Tooltip>
                        <Tabs.Indicator />
                    </Tabs.Tab>
                ))}
            </Tabs.List>
            {THEME_OPTIONS.map((option) => (
                <Tabs.Panel key={option.id} id={option.id} hidden>
                    {null}
                </Tabs.Panel>
            ))}
        </Tabs>
    );
}
