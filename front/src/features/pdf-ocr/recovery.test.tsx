import { afterEach, expect, test } from "bun:test";

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

import { PdfRecovery } from "./recovery";

const originalFetch = globalThis.fetch;
afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
});

test("controlled complete pair has no duplicate picker and discards a late previous-source job", async () => {
    const pdf = new File(["synthetic"], "other-name.pdf");
    const keys = new File(["{}"], "different-name.yaml");
    let finish: (value: Response) => void = () => {};
    globalThis.fetch = (() =>
        new Promise<Response>((resolve) => {
            finish = resolve;
        })) as unknown as typeof fetch;
    const view = render(<PdfRecovery file={pdf} keysFile={keys} />);
    expect(view.container.querySelector('input[type="file"]')).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Восстановить PDF" }));
    await waitFor(() =>
        expect(view.getByRole("progressbar", { name: "Восстанавливаем PDF" })).toBeTruthy(),
    );
    view.rerender(<PdfRecovery file={new File(["foreign"], "new.pdf")} keysFile={keys} />);
    finish(Response.json({ job_id: "old", status_url: "/old", result_url: "/old-result" }));
    await waitFor(() => expect(view.queryByRole("progressbar")).toBeNull());
    expect(view.queryByRole("link", { name: "Скачать восстановленный PDF" })).toBeNull();
});

test("standalone pair is selected together and malformed selection preserves visible source with refusal", () => {
    const view = render(<PdfRecovery />);
    const input = view.container.querySelector('input[type="file"]')!;
    fireEvent.change(input, {
        target: { files: [new File(["pdf"], "one.pdf"), new File(["yaml"], "two.yaml")] },
    });
    expect(view.getByText("one.pdf + two.yaml")).toBeTruthy();
    fireEvent.change(input, { target: { files: [new File(["wrong"], "bad.docx")] } });
    expect(view.getByRole("alert").textContent).toContain("Выберите PDF и YAML вместе");
    expect(view.getByText("one.pdf + two.yaml")).toBeTruthy();
});
