"use client";

import { Label, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { Computer, HalfMoon, SunLight } from "iconoir-react";
import { useId, useMemo } from "react";

import type { ThemePreference } from "@/shared/theme-preference";

/** Account preferences offered in the profile dialog. */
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
    const labelId = useId();
    const selectedKeys = useMemo(() => new Set([theme]), [theme]);
    return (
        <div className="theme-selector">
            <Label id={labelId}>Тема оформления</Label>
            <ToggleButtonGroup
                aria-labelledby={labelId}
                className="theme-selector__group"
                fullWidth
                isDisabled={isDisabled}
                selectionMode="single"
                selectedKeys={selectedKeys}
                onSelectionChange={(keys) => {
                    const option = THEME_OPTIONS.find(({ id }) => keys.has(id));
                    if (option) onThemeChange(option.id);
                }}
            >
                {THEME_OPTIONS.map(({ id, label, Icon }, index) => (
                    <ToggleButton
                        aria-label={`${label} тема`}
                        data-preference={id}
                        id={id}
                        key={id}
                    >
                        {index > 0 ? <ToggleButtonGroup.Separator /> : null}
                        <Icon className="size-4" aria-hidden="true" />
                        {label}
                    </ToggleButton>
                ))}
            </ToggleButtonGroup>
        </div>
    );
}
