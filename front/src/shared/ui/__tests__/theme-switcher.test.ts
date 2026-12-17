import { describe, expect, it } from "bun:test";

import { THEME_OPTIONS } from "@/shared/ui/theme-switcher";

describe("THEME_OPTIONS", () => {
    it("offers the three documented preferences in order", () => {
        expect(THEME_OPTIONS.map((option) => [option.id, option.label])).toEqual([
            ["system", "Системная"],
            ["light", "Светлая"],
            ["dark", "Тёмная"],
        ]);
    });
});
