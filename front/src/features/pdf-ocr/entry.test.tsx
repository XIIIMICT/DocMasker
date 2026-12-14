import { afterEach, expect, test } from "bun:test";

import { cleanup, fireEvent, render } from "@testing-library/react";

import { PdfEntry } from "./entry";

afterEach(cleanup);

test("whole-card nested drop admits one PDF and rejects multiple, unsupported, oversized, unavailable and busy without replacing source", () => {
    const files: File[] = [];
    const view = render(
        <PdfEntry
            destination="pdf"
            onDestinationChange={() => {}}
            onFile={(file) => files.push(file)}
        />,
    );
    const pdf = new File(["synthetic"], "source.pdf");
    const nested = view.getByText("Работа с PDF");
    const drop = (items: File[]) =>
        fireEvent.drop(nested, { dataTransfer: { files: items, types: ["Files"] } });
    expect(drop([pdf])).toBe(false);
    expect(files).toEqual([pdf]);
    drop([pdf, pdf]);
    expect(view.getByRole("alert").textContent).toContain("ровно один");
    drop([new File(["bad"], "source.docx")]);
    expect(view.getByRole("alert").textContent).toContain("нужен файл PDF");
    const large = new File(["x"], "large.pdf");
    Object.defineProperty(large, "size", { value: 25 * 1024 ** 2 + 1 });
    drop([large]);
    expect(view.getByRole("alert").textContent).toContain("25 МиБ");
    view.rerender(
        <PdfEntry
            destination="pdf"
            busy
            onDestinationChange={() => {}}
            onFile={(file) => files.push(file)}
        />,
    );
    drop([pdf]);
    expect(view.getByRole("alert").textContent).toContain("Дождитесь");
    view.rerender(
        <PdfEntry
            destination="docx"
            onDestinationChange={() => {}}
            onFile={(file) => files.push(file)}
        />,
    );
    drop([pdf]);
    expect(view.getByRole("alert").textContent).toContain("недоступно");
    expect(files).toEqual([pdf]);
});

test("PDF output has an explicit irreversible explanation and uploads the source", () => {
    const uploaded: File[] = [];
    const view = render(
        <PdfEntry
            destination="pdf"
            wordReady
            excelReady
            onDestinationChange={() => {}}
            onFile={(file) => {
                uploaded.push(file);
            }}
        />,
    );
    expect(view.getByRole("region", { name: "Выбранное действие PDF" }).textContent).toContain(
        "По умолчанию PDF необратим",
    );
    expect(view.getByRole("button", { name: "Распознать скан в Word или Excel" })).toBeTruthy();
    expect(view.queryByRole("tab", { name: "Word + YAML" })).toBeNull();
    expect(view.queryByRole("tab", { name: "Excel + YAML" })).toBeNull();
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
