"use client";

import { ToggleButton } from "@heroui/react";
import { DesignNib } from "iconoir-react";
import { useEffect, useState } from "react";

import { usePalette } from "./palette-provider";
import { POSTER_STORAGE_KEY } from "./poster-state";
import { useSecret } from "./secret-provider";

export function usePosterAppearance() {
    const [enabled, setEnabled] = useState(false);
    useEffect(() => setEnabled(document.documentElement.dataset.poster === "on"), []);

    function change(next: boolean) {
        document.documentElement.dataset.poster = next ? "on" : "off";
        setEnabled(next);
        try {
            localStorage.setItem(POSTER_STORAGE_KEY, next ? "on" : "off");
        } catch {
            // The chosen appearance still applies to the current page.
        }
    }

    return { enabled, change };
}

export function PosterAppearance({ compact = false }: { compact?: boolean }) {
    const { palette } = usePalette();
    const { active: secret } = useSecret();
    const { enabled, change } = usePosterAppearance();
    if (secret || palette === "corporate") return null;

    return (
        <ToggleButton
            aria-label="Плакатная тема"
            isIconOnly={compact}
            isSelected={enabled}
            onChange={change}
            size="sm"
            variant="ghost"
        >
            <DesignNib aria-hidden="true" />
            {!compact && "Плакатная тема"}
        </ToggleButton>
    );
}
