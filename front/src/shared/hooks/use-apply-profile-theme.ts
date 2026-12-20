"use client";

import { useTheme } from "next-themes";
import { useEffect, useRef } from "react";

import type { ThemePreference } from "@/shared/theme-preference";

export function useApplyProfileTheme(savedTheme: ThemePreference): void {
    const { setTheme, theme } = useTheme();
    const hasAppliedSavedThemeRef = useRef(false);

    useEffect(() => {
        if (hasAppliedSavedThemeRef.current || theme === undefined) return;
        hasAppliedSavedThemeRef.current = true;
        if (theme !== savedTheme) setTheme(savedTheme);
    }, [savedTheme, setTheme, theme]);
}
