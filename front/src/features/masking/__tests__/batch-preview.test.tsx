import { afterEach, expect, spyOn, test } from "bun:test";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { BatchPreview } from "../batch-preview";

afterEach(cleanup);

test("shows inspected entries and skips other formats without claiming analysis", async () => {
    const fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({
            entries: [
                { id: 0, name: "заявление.docx", size: 1024, kind: "docx" },
                { id: 1, name: "письмо.rtf", size: 2048, kind: "rtf" },
                { id: 2, name: "заметки.txt", size: 1024, kind: null },
            ],
        }),
    );
    try {
        const { container } = render(<BatchPreview />);
        const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
        fireEvent.change(input, { target: { files: [new File(["fixture"], "test.zip")] } });
        const doc = await screen.findByText("заявление.docx");
        expect(
            within(doc.closest('[role="row"], tr')!).getByText("Найден · содержимое не проверено"),
        ).toBeTruthy();
        expect(screen.getByText("письмо.rtf")).toBeTruthy();
        expect(screen.getByText("Пропущен · другой формат")).toBeTruthy();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
        fetchMock.mockRestore();
    }
});
