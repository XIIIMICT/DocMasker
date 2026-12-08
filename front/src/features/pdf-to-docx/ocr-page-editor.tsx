"use client";

import { Button, Chip, Label, TextArea } from "@heroui/react";
import { useEffect, useRef, useState } from "react";

export type OcrBlock =
    | { kind: "paragraph"; text: string }
    | { kind: "table"; rows: string[][]; merges?: number[][]; source_box?: number[] };
type Location = { block: number; row: number | null; column: number; address: string };

function letter(column: number) {
    return String.fromCharCode(65 + column);
}

/** Correct recognized cell text before the separate masking review. */
export function OcrPageEditor({
    page,
    blocks,
    busy,
    onChange,
    onEditingChange,
}: {
    page: number;
    blocks: OcrBlock[];
    busy: boolean;
    onChange: (blocks: OcrBlock[]) => void;
    onEditingChange: (editing: boolean) => void;
}) {
    const [selected, setSelected] = useState<Location | null>(null);
    const [draft, setDraft] = useState("");
    const [editing, setEditing] = useState(false);
    const [accepted, setAccepted] = useState<Set<string>>(new Set());
    const input = useRef<HTMLTextAreaElement>(null);
    const grid = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (busy || selected || !blocks.length) return;
        const tableIndex = blocks.findIndex((block) => block.kind === "table");
        const blockIndex = tableIndex < 0 ? 0 : tableIndex;
        const block = blocks[blockIndex];
        const previousRows = blocks
            .slice(0, blockIndex)
            .reduce((total, item) => total + (item.kind === "table" ? item.rows.length + 1 : 1), 0);
        setSelected({
            block: blockIndex,
            row: block.kind === "table" ? 0 : null,
            column: 0,
            address: `A${previousRows + 1}`,
        });
        setDraft(block.kind === "table" ? block.rows[0][0] : block.text);
        const target = grid.current?.querySelector<HTMLElement>("[data-ocr-table-start]");
        if (target && grid.current)
            grid.current.scrollTop +=
                target.getBoundingClientRect().top - grid.current.getBoundingClientRect().top - 32;
    }, [blocks, busy, selected]);
    useEffect(() => {
        onEditingChange(editing);
        if (editing) input.current?.focus();
        return () => onEditingChange(false);
    }, [editing, onEditingChange]);
    const source: OcrBlock[] = blocks.length ? blocks : [{ kind: "paragraph", text: "" }];
    const columns = Math.max(1, ...source.map((b) => (b.kind === "table" ? b.rows[0].length : 1)));
    const key = (at: Location) => `${at.block}:${at.row}:${at.column}`;
    function choose(at: Location, value: string) {
        if (editing) return;
        setSelected(at);
        setDraft(value);
    }
    function accept() {
        if (!selected) return;
        const next = [...source];
        const block = source[selected.block];
        if (block.kind === "paragraph") next[selected.block] = { ...block, text: draft };
        else {
            const rows = block.rows.map((row) => [...row]);
            rows[selected.row!][selected.column] = draft;
            next[selected.block] = { ...block, rows };
        }
        onChange(next);
        setAccepted((old) => new Set([...old, key(selected)]));
        setEditing(false);
    }
    function cancel() {
        if (!selected) return;
        const block = source[selected.block];
        setDraft(
            block.kind === "paragraph" ? block.text : block.rows[selected.row!][selected.column],
        );
        setEditing(false);
    }
    let offset = 0;
    return (
        <section
            className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
            aria-label="Правка распознанных ячеек"
        >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                <Label>
                    {selected ? `Ячейка ${selected.address}` : "Выберите ячейку в таблице"}
                </Label>
                {selected && accepted.has(key(selected)) && (
                    <Chip size="sm" variant="soft">
                        Проверена
                    </Chip>
                )}
                <div className="flex flex-wrap gap-1">
                    <Button
                        size="sm"
                        variant="tertiary"
                        isDisabled={busy || !selected || editing}
                        onPress={() => setEditing(true)}
                    >
                        Заменить
                    </Button>
                    <Button size="sm" isDisabled={busy || !selected} onPress={accept}>
                        Принять
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        isDisabled={busy || !editing}
                        onPress={cancel}
                    >
                        Отменить
                    </Button>
                </div>
            </div>
            <TextArea
                ref={input}
                rows={2}
                className="max-h-24 min-h-14 shrink-0"
                aria-label="Значение ячейки OCR"
                value={draft}
                readOnly={!editing}
                disabled={busy || !selected}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === "Escape") cancel();
                }}
            />
            <p className="text-muted shrink-0 text-xs">
                Здесь исправляется текст OCR. Проверка маскировки — на следующем этапе.
            </p>
            <div
                ref={grid}
                className="min-h-0 flex-1 overflow-auto"
                tabIndex={0}
                aria-label={`Распознанный лист страницы ${page}`}
            >
                <table className="w-max min-w-full border-collapse text-sm">
                    <thead className="bg-default sticky top-0 z-10">
                        <tr>
                            <th className="border-border border px-2 py-1" />
                            {Array.from({ length: columns }, (_, col) => (
                                <th
                                    key={col}
                                    scope="col"
                                    className="border-border min-w-28 border px-2 py-1 font-normal"
                                >
                                    {letter(col)}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {source.map((block, blockIndex) => {
                            const start = offset;
                            const values = block.kind === "table" ? block.rows : [[block.text]];
                            offset += values.length + (block.kind === "table" ? 1 : 0);
                            return [
                                ...values.map((row, rowIndex) => (
                                    <tr
                                        key={`${blockIndex}-${rowIndex}`}
                                        data-ocr-table-start={
                                            block.kind === "table" && rowIndex === 0
                                                ? true
                                                : undefined
                                        }
                                    >
                                        <th
                                            scope="row"
                                            className="bg-default border-border border px-2 py-1 font-normal"
                                        >
                                            {start + rowIndex + 1}
                                        </th>
                                        {row.map((cell, col) => {
                                            const area =
                                                block.kind === "table"
                                                    ? block.merges?.find(
                                                          ([a, b, c, d]) =>
                                                              a <= rowIndex &&
                                                              rowIndex <= c &&
                                                              b <= col &&
                                                              col <= d,
                                                      )
                                                    : null;
                                            if (area && (area[0] !== rowIndex || area[1] !== col))
                                                return null;
                                            const at: Location = {
                                                block: blockIndex,
                                                row: block.kind === "table" ? rowIndex : null,
                                                column: col,
                                                address: `${letter(col)}${start + rowIndex + 1}`,
                                            };
                                            return (
                                                <td
                                                    key={col}
                                                    rowSpan={area ? area[2] - area[0] + 1 : 1}
                                                    colSpan={
                                                        block.kind === "paragraph"
                                                            ? columns
                                                            : area
                                                              ? area[3] - area[1] + 1
                                                              : 1
                                                    }
                                                    className="border-border max-w-72 min-w-28 border p-0 align-top"
                                                >
                                                    <Button
                                                        size="sm"
                                                        variant={
                                                            selected && key(selected) === key(at)
                                                                ? "secondary"
                                                                : "ghost"
                                                        }
                                                        aria-label={`Ячейка ${at.address}`}
                                                        aria-pressed={
                                                            !!selected && key(selected) === key(at)
                                                        }
                                                        isDisabled={busy || editing}
                                                        className="h-auto min-h-8 w-full min-w-0 justify-start px-2 py-1 text-left font-normal whitespace-normal"

                                                        onPress={() => choose(at, cell)}
                                                    >
                                                        <span
                                                            className="line-clamp-2 whitespace-pre-wrap"
                                                            title={cell}
                                                        >
                                                            {cell || "\u00a0"}
                                                        </span>
                                                    </Button>
                                                </td>
                                            );
                                        })}
                                    </tr>
                                )),
                                ...(block.kind === "table"
                                    ? [
                                          <tr key={`${blockIndex}-gap`} aria-hidden>
                                              <th className="bg-default border-border border px-2 py-1 font-normal">
                                                  {offset}
                                              </th>
                                              <td
                                                  colSpan={columns}
                                                  className="border-border h-3 border"
                                              />
                                          </tr>,
                                      ]
                                    : []),
                            ];
                        })}
                    </tbody>
                </table>
            </div>
        </section>
    );
}
