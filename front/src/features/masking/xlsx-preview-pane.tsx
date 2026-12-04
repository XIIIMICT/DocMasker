"use client";

import { Button, Dropdown, Input, Label, Spinner, Table, Tabs } from "@heroui/react";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";

import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";

import {
    axisTitle,
    cellKey,
    columnName,
    proposalLabel,
    sameAxis,
    type MaskedPreview,
    type PreviewCell,
    type PreviewMode,
    type SheetPreview,
    type XlsxAssignment,
    type XlsxAxis,
    type XlsxProposal,
} from "./xlsx-review-data";

type Assign = (target: XlsxAxis, label: string | null) => void;

function AxisMenu({
    target,
    assignments,
    onAssign,
    disabled,
    children,
}: {
    target: XlsxAxis;
    assignments: XlsxAssignment[];
    onAssign: Assign;
    disabled: boolean;
    children: ReactNode;
}) {
    const label = axisTitle(target);
    const current = assignments.find((item) => sameAxis(item, target));
    return (
        <Dropdown>
            <Button
                size="sm"
                variant={current ? "secondary" : "ghost"}
                isDisabled={disabled}
                aria-label={label + " — назначить тип"}
            >
                {children}
            </Button>
            <Dropdown.Popover placement="bottom start">
                <Dropdown.Menu
                    aria-label={"Тип маскировки · " + label}
                    onAction={(key) => onAssign(target, key === "clear" ? null : String(key))}
                >
                    {LABEL_CATALOGUE.map((item) => (
                        <Dropdown.Item key={item.id} id={item.id}>
                            <Label>{item.id === "person" ? "ФИО" : item.title}</Label>
                        </Dropdown.Item>
                    ))}
                    {current ? (
                        <Dropdown.Item id="clear">
                            <Label>Снять назначение</Label>
                        </Dropdown.Item>
                    ) : null}
                </Dropdown.Menu>
            </Dropdown.Popover>
        </Dropdown>
    );
}

function parseAxis(input: string, sheet: SheetPreview): XlsxAxis | null {
    const value = input.trim().toUpperCase();
    if (/^\d{1,7}$/.test(value)) {
        const index = Number(value);
        return index > 0 && index <= sheet.row_count
            ? { sheet: sheet.name, axis: "row", index }
            : null;
    }
    if (!/^[A-Z]{1,3}$/.test(value)) return null;
    let index = 0;
    for (const letter of value) index = 26 * index + letter.charCodeAt(0) - 64;
    return index <= sheet.column_count ? { sheet: sheet.name, axis: "column", index } : null;
}

function AxisPicker({
    sheet,
    assignments,
    onAssign,
    busy,
}: {
    sheet: SheetPreview;
    assignments: XlsxAssignment[];
    onAssign: Assign;
    busy: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [value, setValue] = useState("");
    const target = parseAxis(value, sheet);
    return (
        <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" aria-expanded={open} onPress={() => setOpen(!open)}>
                Указать строку или столбец
            </Button>
            {open ? (
                <>
                    <Input
                        aria-label="Строка или столбец"
                        className="w-28"
                        placeholder="B или 30"
                        value={value}
                        onChange={(event) => setValue(event.target.value)}
                    />
                    {target ? (
                        <AxisMenu
                            target={target}
                            assignments={assignments}
                            onAssign={onAssign}
                            disabled={busy}
                        >
                            Назначить тип
                        </AxisMenu>
                    ) : (
                        <p className="text-muted text-xs">
                            Введите букву столбца или номер строки.
                        </p>
                    )}
                </>
            ) : null}
        </div>
    );
}

function cellId(sheetIndex: number, coordinate: string): string {
    return ["xlsx-cell", sheetIndex, coordinate].join("-");
}

export function XlsxPreviewPane({
    sheets,
    activeSheet,
    onSheetChange,
    mode,
    onMode,
    masked,
    previewError,
    onRetry,
    selected,
    byCell,
    onSelect,
    assignments,
    onAssign,
    busy,
    pending,
    loading,
    loadError,
    interactive,
}: {
    sheets: SheetPreview[];
    activeSheet: string;
    onSheetChange: (sheet: string) => void;
    mode: PreviewMode;
    onMode: (mode: PreviewMode) => void;
    masked: MaskedPreview | null;
    previewError: string | null;
    onRetry: () => void;
    selected: XlsxProposal | null;
    byCell: Map<string, XlsxProposal[]>;
    onSelect: (proposal: XlsxProposal) => void;
    assignments: XlsxAssignment[];
    onAssign: Assign;
    busy: boolean;
    pending: number;
    loading: boolean;
    loadError: string | null;
    interactive: boolean;
}) {
    const original = mode === "original";
    const ready = original || masked !== null;
    const sheetIndex = sheets.findIndex((item) => item.name === activeSheet);
    const sheet = sheets[sheetIndex];
    const selection = selected?.sheet === activeSheet ? selected : null;
    const selectedRow = selection?.row ?? 1;
    const selectedColumn = selection?.column ?? 1;
    const rows = useMemo(() => {
        const first = Array.from({ length: Math.min(sheet?.row_count ?? 0, 12) }, (_, i) => i + 1);
        const all = [...new Set([...first, ...(sheet?.cells.map((item) => item.row) ?? [])])].sort(
            (a, b) => a - b,
        );
        return all.length <= 80
            ? all
            : all.filter((row) => row <= 12 || Math.abs(row - selectedRow) <= 10);
    }, [sheet, selectedRow]);
    const columns = useMemo(() => {
        const first = Array.from(
            { length: Math.min(sheet?.column_count ?? 0, 8) },
            (_, i) => i + 1,
        );
        const all = [
            ...new Set([...first, ...(sheet?.cells.map((item) => item.column) ?? [])]),
        ].sort((a, b) => a - b);
        return all.length <= 24
            ? all
            : all.filter((column) => column <= 8 || Math.abs(column - selectedColumn) <= 3);
    }, [sheet, selectedColumn]);
    const cells = useMemo(
        () => new Map(sheet?.cells.map((cell) => [cell.coordinate, cell]) ?? []),
        [sheet],
    );

    useEffect(() => {
        if (!selection || !ready || mode === "keys") return;
        document.getElementById(cellId(sheetIndex, selection.cell))?.scrollIntoView({
            block: "center",
            inline: "center",
            behavior: "smooth",
        });
    }, [selection, sheetIndex, ready, mode]);

    function highlightedValue(cell: PreviewCell): ReactNode {
        const matches = byCell.get(cellKey(activeSheet, cell.coordinate));
        if (!matches?.length) return cell.value;
        const characters = Array.from(cell.value);
        const parts: ReactNode[] = [];
        let cursor = 0;
        for (const item of [...matches].sort((a, b) => a.start - b.start)) {
            if (item.start < cursor || item.end > characters.length) continue;
            const source = characters.slice(item.start, item.end).join("");
            const marker = masked?.markers[item.id];
            parts.push(characters.slice(cursor, item.start).join(""));
            parts.push(
                original || marker ? (
                    <button
                        key={item.id}
                        aria-pressed={selected?.id === item.id}
                        className={
                            "xlsx-review__match xlsx-review__mark is-" +
                            item.decision +
                            (!original && marker ? " is-marker" : "")
                        }
                        type="button"
                        onClick={() => onSelect(item)}
                        title={proposalLabel(item)}
                    >
                        {original ? source : marker}
                    </button>
                ) : (
                    <Fragment key={item.id}>{source}</Fragment>
                ),
            );
            cursor = item.end;
        }
        parts.push(characters.slice(cursor).join(""));
        return parts;
    }

    function heading(axis: XlsxAxis["axis"], index: number, text: string) {
        return original && interactive ? (
            <AxisMenu
                target={{ sheet: activeSheet, axis, index }}
                assignments={assignments}
                disabled={busy}
                onAssign={onAssign}
            >
                {text}
            </AxisMenu>
        ) : (
            text
        );
    }

    return (
        <div className="xlsx-review__preview" aria-label="Предпросмотр Excel">
            <Tabs
                className="flex min-h-0 flex-1 flex-col gap-2"
                selectedKey={mode}
                onSelectionChange={(key) => {
                    if (key === "original" || key === "result" || key === "keys") onMode(key);
                }}
            >
                <Tabs.ListContainer className="max-w-full self-start">
                    <Tabs.List aria-label="Вид предпросмотра Excel">
                        <Tabs.Tab id="original" className="min-w-max whitespace-nowrap">
                            Оригинал с пометками <Tabs.Indicator />
                        </Tabs.Tab>
                        <Tabs.Tab
                            id="result"
                            isDisabled={!interactive}
                            className="min-w-max whitespace-nowrap"
                        >
                            Итоговый XLSX <Tabs.Indicator />
                        </Tabs.Tab>
                        <Tabs.Tab
                            id="keys"
                            isDisabled={!interactive || !masked?.keys}
                            className="min-w-max whitespace-nowrap"
                        >
                            Ключи демаскировки <Tabs.Indicator />
                        </Tabs.Tab>
                    </Tabs.List>
                </Tabs.ListContainer>
                <Tabs.Panel
                    id={mode}
                    className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-auto"
                >
                    {!sheets.length ? (
                        loading ? (
                            <p className="m-auto flex items-center gap-2 text-sm" role="status">
                                <Spinner size="sm" /> Загружаем предпросмотр книги…
                            </p>
                        ) : (
                            <div className="m-auto flex flex-col items-center gap-2 text-center">
                                <p role="alert" className="text-danger text-sm">
                                    {loadError ?? "В книге нет листов для предпросмотра."}
                                </p>
                                {loadError ? (
                                    <Button variant="secondary" size="sm" onPress={onRetry}>
                                        Повторить
                                    </Button>
                                ) : null}
                            </div>
                        )
                    ) : !ready ? (
                        previewError ? (
                            <div className="flex flex-col items-start gap-2">
                                <p role="alert" className="text-danger text-sm">
                                    {previewError}
                                </p>
                                <Button variant="secondary" size="sm" onPress={onRetry}>
                                    Повторить
                                </Button>
                            </div>
                        ) : (
                            <p className="flex items-center gap-2 text-sm" role="status">
                                <Spinner size="sm" /> Готовим предпросмотр…
                            </p>
                        )
                    ) : mode === "keys" ? (
                        <>
                            <p className="text-muted text-sm">Ключи содержат исходные значения.</p>
                            {pending ? (
                                <p className="text-muted text-sm">
                                    Ключи обновятся при проверке предложений.
                                </p>
                            ) : null}
                            {masked?.keys ? (
                                <pre
                                    className="overflow-auto [overflow-wrap:anywhere] whitespace-pre-wrap"
                                    aria-label="Ключи демаскировки YAML"
                                >
                                    {masked.keys}
                                </pre>
                            ) : (
                                <p className="text-sm">Ключей пока нет.</p>
                            )}
                        </>
                    ) : (
                        <Tabs
                            className="flex min-h-0 flex-1 flex-col gap-2"
                            selectedKey={activeSheet}
                            onSelectionChange={(key) => onSheetChange(String(key))}
                        >
                            <Tabs.ListContainer>
                                <Tabs.List aria-label="Листы книги">
                                    {sheets.map((item) => (
                                        <Tabs.Tab key={item.name} id={item.name}>
                                            {item.name} <Tabs.Indicator />
                                        </Tabs.Tab>
                                    ))}
                                </Tabs.List>
                            </Tabs.ListContainer>
                            {sheet ? (
                                <Tabs.Panel
                                    id={sheet.name}
                                    className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
                                >
                                    {original && interactive ? (
                                        <>
                                            <p className="text-muted text-sm">
                                                Нажмите на букву столбца или номер строки, чтобы
                                                назначить тип.
                                            </p>
                                            <AxisPicker
                                                key={sheet.name}
                                                sheet={sheet}
                                                assignments={assignments}
                                                busy={busy}
                                                onAssign={onAssign}
                                            />
                                        </>
                                    ) : pending ? (
                                        <p className="text-muted text-sm">
                                            Предложения на проверке показаны замаскированными.
                                        </p>
                                    ) : null}
                                    <Table variant="secondary" className="min-h-0">
                                        <Table.ScrollContainer className="min-h-0 overflow-auto">
                                            <Table.Content aria-label={sheet.name}>
                                                <Table.Header>
                                                    <Table.Column
                                                        isRowHeader
                                                        aria-label="Номер строки"
                                                    >
                                                        №
                                                    </Table.Column>
                                                    {columns.map((column) => (
                                                        <Table.Column
                                                            key={column}
                                                            id={columnName(column)}
                                                        >
                                                            {heading(
                                                                "column",
                                                                column,
                                                                columnName(column),
                                                            )}
                                                        </Table.Column>
                                                    ))}
                                                </Table.Header>
                                                <Table.Body renderEmptyState={() => "Лист пуст."}>
                                                    {rows.map((row, index) => (
                                                        <Table.Row key={row} id={row}>
                                                            <Table.Cell>
                                                                {index > 0 &&
                                                                row > rows[index - 1] + 1
                                                                    ? "⋯ "
                                                                    : ""}
                                                                {heading("row", row, String(row))}
                                                            </Table.Cell>
                                                            {columns.map((column) => {
                                                                const coordinate =
                                                                    columnName(column) + row;
                                                                const cell = cells.get(coordinate);
                                                                return (
                                                                    <Table.Cell key={coordinate}>
                                                                        <div
                                                                            className="xlsx-review__cell"
                                                                            id={cellId(
                                                                                sheetIndex,
                                                                                coordinate,
                                                                            )}
                                                                            title={coordinate}
                                                                        >
                                                                            {cell
                                                                                ? highlightedValue(
                                                                                      cell,
                                                                                  )
                                                                                : null}
                                                                        </div>
                                                                    </Table.Cell>
                                                                );
                                                            })}
                                                        </Table.Row>
                                                    ))}
                                                </Table.Body>
                                            </Table.Content>
                                        </Table.ScrollContainer>
                                    </Table>
                                </Tabs.Panel>
                            ) : null}
                        </Tabs>
                    )}
                </Tabs.Panel>
            </Tabs>
        </div>
    );
}
