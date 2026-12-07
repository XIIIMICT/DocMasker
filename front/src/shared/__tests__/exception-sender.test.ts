import { describe, expect, test } from "bun:test";

import { exceptionSenderLines, validExceptionSender } from "../exception-sender";

describe("self-reported exception proposal sender", () => {
    test("requires a name and a valid email without line breaks", () => {
        expect(validExceptionSender("Иванов Иван Иванович", "employee@example.test")).toBe(true);
        for (const [name, email] of [
            ["", "employee@example.test"],
            ["Иванов", "employee@example.test"],
            ["Иванов Иван", "broken"],
            ["Иванов Иван", "a@example.test\nBcc: other@example.test"],
        ])
            expect(validExceptionSender(name, email)).toBe(false);
    });
    test("both notification transports use the explicit self-reported sender block", () => {
        expect(
            exceptionSenderLines({
                sender_name: "Иванов Иван Иванович",
                sender_email: "employee@example.test",
            }),
        ).toEqual([
            "Отправитель (указано в форме):",
            "ФИО сотрудника: Иванов Иван Иванович",
            "Email: employee@example.test",
        ]);
    });
});
