"use client";

import { Toast } from "@heroui/react";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import type { ReactNode } from "react";

import { PaletteProvider } from "@/shared/ui/palette-provider";
import { SecretProvider } from "@/shared/ui/secret-provider";

export function Providers({
    children,
    paletteEnabled,
}: {
    children: ReactNode;
    paletteEnabled: boolean;
}) {
    return (
        <NextThemesProvider
            attribute="class"
            defaultTheme="system"
            disableTransitionOnChange
            enableSystem
        >
            <PaletteProvider enabled={paletteEnabled}>
                <SecretProvider>
                    <Toast.Provider />
                    {children}
                </SecretProvider>
            </PaletteProvider>
        </NextThemesProvider>
    );
}
