import type { Metadata } from "next";

import { paletteBootstrap } from "@/shared/ui/palette-state";
import { posterBootstrap } from "@/shared/ui/poster-state";
import { secretBootstrap } from "@/shared/ui/secret-state";

import { Providers } from "./providers";

import "./globals.css";
import "./poster.css";
import "./secret.css";

// The server-owned palette gate must be read per request, including routes that
// would otherwise be prerendered. Never freeze a test flag into static HTML.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    description: "Маскирование чувствительной информации в тексте и DOCX-файлах",
    applicationName: "Маскировщик документов Каштанка",
    icons: {
        icon: "/ruschem_icon.png",
        apple: "/ruschem_icon.png",
    },
};

export default function RootLayout({
    children,
}: Readonly<{
    children: React.ReactNode;
}>) {
    const paletteEnabled = process.env.CORPORATE_PALETTE_TEST === "true";
    return (
        <html
            lang="ru"
            className="h-full antialiased"
            data-palette-test={paletteEnabled ? "true" : undefined}
            suppressHydrationWarning
        >
            <head>
                <script dangerouslySetInnerHTML={{ __html: paletteBootstrap(paletteEnabled) }} />
                <script dangerouslySetInnerHTML={{ __html: secretBootstrap() }} />
                <script dangerouslySetInnerHTML={{ __html: posterBootstrap() }} />
                {/* Plain <title> (no metadata.title): Next/React 19 re-applies a
                    metadata title after hydration and would overwrite the
                    client-set per-mode title. This static value is only the
                    pre-hydration label; MaskerPage sets the mode-specific one. */}
                <title>Каштанка / Маскировка</title>
            </head>
            <body className="bg-background text-foreground min-h-full font-sans">
                <Providers paletteEnabled={paletteEnabled}>{children}</Providers>
            </body>
        </html>
    );
}
