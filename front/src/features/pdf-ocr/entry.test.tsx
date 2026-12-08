import { afterEach, expect, test } from "bun:test";

import { cleanup, fireEvent, render } from "@testing-library/react";

import { PdfEntry } from "./entry";

afterEach(cleanup);

test("PDF output has an explicit irreversible explanation and uploads the source", () => {
    const uploaded: File[] = [];
    const view = render(
        <PdfEntry
            destination="pdf"
            onDestinationChange={() => {}}
            onFile={(file) => {
                uploaded.push(file);
            }}
        />,
    );
    expect(view.getByRole("region", { name: "Выбранное действие PDF" }).textContent).toContain(
        "Без YAML и восстановления",
    );
    expect(view.getByRole("button", { name: "Выбрать PDF" }).hasAttribute("disabled")).toBe(false);
    const file = new File(["synthetic"], "synthetic.pdf", { type: "application/pdf" });
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
        target: { files: [file] },
    });
    expect(uploaded[0]).toBe(file);
});

test("the developing Word destination explains YAML scope and cannot upload prematurely", () => {
    const view = render(
        <PdfEntry destination="docx" onDestinationChange={() => {}} onFile={() => {}} />,
    );
    expect(view.getByRole("status").textContent).toContain("после проверки MVP");
    expect(view.getByRole("button", { name: "Выбрать PDF" }).hasAttribute("disabled")).toBe(true);
    expect(view.getByRole("region", { name: "Выбранное действие PDF" }).textContent).toContain(
        "точная вёрстка по YAML не восстанавливаются",
    );
    view.rerender(
        <PdfEntry destination="docx" wordReady onDestinationChange={() => {}} onFile={() => {}} />,
    );
    expect(view.queryByRole("status")).toBeNull();
    expect(view.getByRole("button", { name: "Выбрать PDF" }).hasAttribute("disabled")).toBe(false);
});
