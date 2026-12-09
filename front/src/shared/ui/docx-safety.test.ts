import { expect, test } from "bun:test";

import { safePreviewHref } from "./docx-safety";

test("Word preview links only permit ordinary navigation protocols", () => {
    const base = "https://application.test/";
    for (const href of [
        "#local",
        "https://example.test",
        "mailto:synthetic@example.test",
        "tel:123",
    ])
        expect(safePreviewHref(href, base)).toBe(true);
    for (const href of [
        "javascript:void(0)",
        "data:text/html,test",
        "file:///private/example",
        "blob:other",
    ])
        expect(safePreviewHref(href, base)).toBe(false);
});
