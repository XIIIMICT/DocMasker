import { expect, mock, test } from "bun:test";
import { readFile } from "node:fs/promises";

import { openReviewEmail } from "@/features/masking/review-email";

import guide from "../guide.ru.json";

for (const format of ["DOCX", "XLSX"] as const)
    test(`${format} help describes the actual mailto draft without automatic attachment`, () => {
        const original = window.open;
        const open = mock((_url?: string | URL) => null);
        window.open = open;
        try {
            openReviewEmail(
                format,
                `synthetic.${format.toLowerCase()}`,
                `masked.${format.toLowerCase()}`,
            );
            expect(open).toHaveBeenCalledTimes(1);
            const url = new URL(String(open.mock.calls[0]![0]));
            expect(url.protocol).toBe("mailto:");
            expect([...url.searchParams.keys()].sort()).toEqual(["body", "subject"]);
            expect(url.searchParams.get("body")).toContain(
                "Пожалуйста, приложите к письму скачанный файл",
            );
            expect(url.searchParams.get("body")).toContain(`masked.${format.toLowerCase()}`);
        } finally {
            window.open = original;
        }
    });

test("dictionary guide quotes the current form fields, actions and delivery messages", async () => {
    const form = await readFile(
        new URL("../../../features/masking/exception-request-action.tsx", import.meta.url),
        "utf8",
    );
    const route = await readFile(
        new URL("../../../app/api/exceptions/proposals/route.ts", import.meta.url),
        "utf8",
    );
    const copy = guide.sections.find((item) => item.id === "dictionary")!.paragraphs.join(" ");
    for (const text of [
        "Предложить в словарь",
        "Предложить правило администратору",
        "ФИО сотрудника",
        "Email",
        "Причина",
        "Всегда маскировать",
        "Не маскировать",
        "Отправить администратору",
        "Отмена",
        "Запрос передан администратору в Telegram и по почте.",
        "Запрос передан администратору в Telegram.",
        "Запрос передан администратору по почте.",
        "Не удалось передать запрос администратору.",
    ]) {
        expect(copy).toContain(text);
        expect(form).toContain(text);
    }
    for (const text of [
        "Проверьте ФИО, email, фрагмент, тип, правило и причину.",
        "Подождите перед отправкой следующего запроса.",
    ]) {
        expect(copy).toContain(text);
        expect(route).toContain(text);
    }
});
