import { expect, test } from "bun:test";

import { officeFailureMessage } from "./api";

test("operator errors distinguish conversion loss, unsupported content and resource refusal", () => {
    expect(officeFailureMessage("conversion_mismatch")).toContain("не совпали");
    expect(officeFailureMessage("unsupported_rtf")).toContain("DOCX");
    expect(officeFailureMessage("native_memory_limit")).toContain("памяти");
    expect(officeFailureMessage("accepted_value_remains")).toContain("заблокирована");
});

test("unknown and prototype error keys never echo a parser message", () => {
    const fallback = officeFailureMessage(null);
    for (const code of ["synthetic-private-value", "toString", "__proto__"])
        expect(officeFailureMessage(code)).toBe(fallback);
});

test("opaque Word groups show a plain-language DOCX instruction", () => {
    expect(officeFailureMessage("rtf_opaque_payload")).toBe(
        "Этот RTF содержит темы оформления или служебные данные Word, которые не поддерживаются. Пожалуйста, сохраните документ в формате DOCX и загрузите его",
    );
});
