"use client";

import { Button as HeroButton, type ButtonProps } from "@heroui/react";

import { usePalette } from "./palette-provider";
import { useSecret } from "./secret-provider";

/** Preserve HeroUI composition/ref and the legacy SSR workaround. Palette state
 * becomes corporate after hydration, so native disabled cannot disagree with SSR. */
export function Button(props: ButtonProps) {
    const { palette } = usePalette();
    const { active } = useSecret();
    const disabled =
        props.isDisabled || props["aria-disabled"] === true || props["aria-disabled"] === "true";
    return (
        <HeroButton
            {...props}
            isDisabled={(palette === "corporate" || active) && disabled ? true : props.isDisabled}
        />
    );
}
