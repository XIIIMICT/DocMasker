import JSZip from "jszip";

import { columnName } from "./xlsx-review-data";

const RELATIONSHIPS_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const COLUMNS_PER_PAGE = 8;
const READ_ERROR = "Не удалось прочитать итоговую книгу Excel.";

type PrintBand = {
    columns: Set<number>;
    rows: Map<string, Map<number, string>>;
};

function elements(node: Document | Element, name: string) {
    return Array.from(node.getElementsByTagNameNS("*", name));
}

async function readXml(zip: JSZip, path: string) {
    const entry = zip.file(path);
    if (!entry) throw new Error(READ_ERROR);
    const xml = new DOMParser().parseFromString(await entry.async("string"), "application/xml");
    if (elements(xml, "parsererror").length) throw new Error(READ_ERROR);
    return xml;
}

function stringValue(node: Element) {
    return elements(node, "t")
        .filter((text) => text.parentElement?.localName !== "rPh")
        .map((text) => text.textContent ?? "")
        .join("");
}

function cellValue(cell: Element, sharedStrings: string[]) {
    const value = elements(cell, "v")[0]?.textContent ?? "";
    switch (cell.getAttribute("t")) {
        case "inlineStr":
            return stringValue(cell);
        case "s":
            return value === "" ? "" : (sharedStrings[Number(value)] ?? "");
        case "b":
            return value === "" ? "" : value === "1" ? "ИСТИНА" : "ЛОЖЬ";
        default:
            return value;
    }
}

function printableBands(sheet: Document, sharedStrings: string[]) {
    const hiddenColumns = elements(sheet, "col")
        .filter((column) => ["1", "true"].includes(column.getAttribute("hidden") ?? ""))
        .map((column) => [Number(column.getAttribute("min")), Number(column.getAttribute("max"))]);
    const bands = new Map<number, PrintBand>();
    for (const row of elements(sheet, "row")) {
        if (["1", "true"].includes(row.getAttribute("hidden") ?? "")) continue;
        for (const cell of elements(row, "c")) {
            const coordinate = /^([A-Z]+)([1-9]\d*)$/.exec(cell.getAttribute("r") ?? "");
            if (!coordinate) continue;
            const [, letters, rowNumber] = coordinate;
            const column = Array.from(letters).reduce(
                (index, letter) => index * 26 + letter.charCodeAt(0) - 64,
                0,
            );
            if (hiddenColumns.some(([min, max]) => column >= min && column <= max)) continue;
            const value = cellValue(cell, sharedStrings);
            if (value === "") continue;
            const bandIndex = Math.floor((column - 1) / COLUMNS_PER_PAGE);
            let band = bands.get(bandIndex);
            if (!band) {
                band = { columns: new Set(), rows: new Map() };
                bands.set(bandIndex, band);
            }
            let values = band.rows.get(rowNumber);
            if (!values) {
                values = new Map();
                band.rows.set(rowNumber, values);
            }
            band.columns.add(column);
            values.set(column, value);
        }
    }
    return [...bands.entries()].sort(([left], [right]) => left - right).map(([, band]) => band);
}

function appendSheet(print: Document, name: string, bands: PrintBand[]) {
    if (!bands.length) {
        const section = print.createElement("section");
        const heading = print.createElement("h2");
        heading.textContent = name;
        const text = print.createElement("p");
        text.textContent = "Лист пуст.";
        section.append(heading, text);
        print.body.append(section);
        return;
    }

    for (const band of bands) {
        const section = print.createElement("section");
        const heading = print.createElement("h2");
        heading.textContent = name;
        const table = print.createElement("table");
        const header = table.createTHead().insertRow();
        const columns = [...band.columns].sort((a, b) => a - b);
        for (const label of ["№", ...columns.map(columnName)]) {
            const cell = print.createElement("th");
            cell.scope = "col";
            cell.textContent = label;
            header.append(cell);
        }
        const body = table.createTBody();
        for (const [rowNumber, values] of band.rows) {
            const row = body.insertRow();
            const label = print.createElement("th");
            label.scope = "row";
            label.textContent = rowNumber;
            row.append(label);
            for (const column of columns) row.insertCell().textContent = values.get(column) ?? "";
        }
        section.append(heading, table);
        print.body.append(section);
    }
}

/** Prepare paginated tables from the saved cells of the final XLSX. */
async function buildPrintDocument(workbook: Blob, signal: AbortSignal) {
    const zip = await JSZip.loadAsync(await workbook.arrayBuffer());
    const [book, relationships, strings] = await Promise.all([
        readXml(zip, "xl/workbook.xml"),
        readXml(zip, "xl/_rels/workbook.xml.rels"),
        zip.file("xl/sharedStrings.xml") ? readXml(zip, "xl/sharedStrings.xml") : null,
    ]);
    const worksheets = new Map(
        elements(relationships, "Relationship")
            .filter((part) => part.getAttribute("Type")?.endsWith("/worksheet"))
            .map((part) => [part.getAttribute("Id"), part.getAttribute("Target")]),
    );
    const sharedStrings = strings ? elements(strings, "si").map(stringValue) : [];

    const print = document.implementation.createHTMLDocument("Итоговый Excel");
    print.documentElement.lang = "ru";
    const style = print.createElement("style");
    style.textContent = `
        @page { size: A4 landscape; margin: 12mm; }
        body { margin: 0; color: #18181b; background: white; font: 10pt system-ui, sans-serif; }
        section + section { break-before: page; }
        h2 { margin: 0 0 8pt; font-size: 15pt; break-after: avoid; overflow-wrap: anywhere; }
        table { width: 100%; border-collapse: collapse; table-layout: fixed; }
        thead { display: table-header-group; }
        tr { break-inside: avoid; }
        th, td { padding: 4pt; border: 0.5pt solid #a1a1aa; text-align: left;
            vertical-align: top; white-space: pre-wrap; overflow-wrap: anywhere; }
        th:first-child { width: 4em; }
    `;
    print.head.append(style);

    for (const sheet of elements(book, "sheet")) {
        signal.throwIfAborted();
        if (["hidden", "veryHidden"].includes(sheet.getAttribute("state") ?? "")) continue;
        const target = worksheets.get(sheet.getAttributeNS(RELATIONSHIPS_NS, "id"));
        if (!target) continue;
        const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
        const values = await readXml(zip, path);
        appendSheet(
            print,
            sheet.getAttribute("name") ?? "Лист",
            printableBands(values, sharedStrings),
        );
    }
    if (!print.body.childElementCount) throw new Error("В книге Excel нет листов для печати.");
    return print;
}

export async function printXlsx(workbook: Blob, host: HTMLElement, signal: AbortSignal) {
    const print = await buildPrintDocument(workbook, signal);
    signal.throwIfAborted();
    const frame = document.createElement("iframe");
    frame.title = "Печать Excel";
    frame.tabIndex = -1;

    await new Promise<void>((resolve, reject) => {
        function cleanup() {
            signal.removeEventListener("abort", cancel);
            frame.remove();
        }
        function cancel() {
            cleanup();
            reject(signal.reason);
        }

        frame.addEventListener(
            "load",
            () => {
                try {
                    const printWindow = frame.contentWindow;
                    if (!printWindow) throw new Error("Не удалось открыть окно печати Excel.");
                    printWindow.addEventListener("afterprint", cleanup, { once: true });
                    printWindow.print();
                    resolve();
                } catch (reason) {
                    cleanup();
                    reject(reason);
                }
            },
            { once: true },
        );
        signal.addEventListener("abort", cancel, { once: true });
        frame.srcdoc = `<!doctype html>${print.documentElement.outerHTML}`;
        host.replaceChildren(frame);
    });
}
