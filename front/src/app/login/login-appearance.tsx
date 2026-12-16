"use client";

import { Tabs } from "@heroui/react";

import { usePalette } from "@/shared/ui/palette-provider";
import { PosterAppearance, usePosterAppearance } from "@/shared/ui/poster-appearance";
import { SecretExit, useSecret } from "@/shared/ui/secret-provider";

const choices = [
    { key: "corporate", title: "Зелёная", label: "Корпоративная палитра", swatch: "#157964" },
    { key: "poster", title: "Плакатная", label: "Плакатная тема", swatch: "#ad593b" },
    { key: "default", title: "Синяя", label: "Текущая палитра", swatch: "#2681d9" },
] as const;

export function LoginAppearance() {
    const { enabled, palette, setPalette } = usePalette();
    const { active: secret } = useSecret();
    const poster = usePosterAppearance();
    if (secret) return <SecretExit />;
    if (!enabled) return <PosterAppearance />;

    return (
        <Tabs
            className="theme-tabs"
            selectedKey={palette === "corporate" ? palette : poster.enabled ? "poster" : "default"}
            onSelectionChange={(key) => {
                poster.change(key === "poster");
                setPalette(key === "corporate" ? "corporate" : "default");
            }}
        >
            <Tabs.ListContainer>
                <Tabs.List aria-label="Палитра">
                    {choices.map(({ key, title, label, swatch }) => (
                        <Tabs.Tab
                            key={key}
                            id={key}
                            aria-label={label}
                            className="gap-1.5 text-xs whitespace-nowrap"
                        >
                            <span
                                aria-hidden="true"
                                className="size-2 shrink-0 rounded-full"
                                style={{ backgroundColor: swatch }}
                            />
                            {title}
                            <Tabs.Indicator />
                        </Tabs.Tab>
                    ))}
                </Tabs.List>
            </Tabs.ListContainer>
        </Tabs>
    );
}
