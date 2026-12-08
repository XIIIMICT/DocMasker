"use client";

import { Button, Chip, Label, TextArea } from "@heroui/react";
import { useEffect, useRef, useState } from "react";

import {
    columnLetter as letter,
    nextReviewCell,
    reviewCells,
    type OcrBlock,
    type OcrCell,
} from "./ocr-cell-review";
export type { OcrBlock } from "./ocr-cell-review";

/** Correct recognized cell text before the separate masking review. */
export function OcrPageEditor({
    page,
    blocks,
    busy,
    reviewed,
    onReviewedChange,
    onChange,
    onEditingChange,
}: {
    page: number;
    blocks: OcrBlock[];
    busy: boolean;
    reviewed: string[];
    onReviewedChange: (keys: string[]) => void;
    onChange: (blocks: OcrBlock[]) => void;
    onEditingChange: (editing: boolean) => void;
}) {
    const [selected, setSelected] = useState<OcrCell | null>(null);
    const [draft, setDraft] = useState("");
    const [editing, setEditing] = useState(false);
    const accepted = new Set(reviewed);
    const source: OcrBlock[] = blocks.length ? blocks : [{ kind: "paragraph", text: "" }];
    const cells = reviewCells(source);
    const acceptedCount = cells.filter((cell) => accepted.has(cell.key)).length;
    const complete = acceptedCount === cells.length;
    const input = useRef<HTMLTextAreaElement>(null);
    const grid = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (busy || selected || !blocks.length) return;
        const entries = reviewCells(blocks);
        const checked = new Set(reviewed);
        const first =
            entries.find((cell) => cell.row !== null && !checked.has(cell.key)) ??
            entries.find((cell) => !checked.has(cell.key)) ??
            entries[0];
        if (first) {
            setSelected(first);
            setDraft(first.value);
        }
    }, [blocks, busy, selected, reviewed]);
    useEffect(() => {
        if (!selected) return;
        const frame = requestAnimationFrame(() => {
            const panel = grid.current;
            const target = panel?.querySelector<HTMLElement>(`[data-ocr-cell="${selected.key}"]`);
            if (!panel || !target) return;
            const bounds = panel.getBoundingClientRect();
            const cell = target.getBoundingClientRect();
            panel.scrollTop += cell.top - bounds.top - (panel.clientHeight - cell.height) / 2;
            panel.scrollLeft += cell.left - bounds.left - (panel.clientWidth - cell.width) / 2;
        });
        return () => cancelAnimationFrame(frame);
    }, [selected?.key, page]);
    useEffect(() => {
        onEditingChange(editing);
        if (editing) input.current?.focus();
        return () => onEditingChange(false);
    }, [editing, onEditingChange]);
    const columns = Math.max(1, ...source.map((b) => (b.kind === "table" ? b.rows[0].length : 1)));
    const key = (at: Pick<OcrCell, "block" | "row" | "column">) =>
        `${at.block}:${at.row}:${at.column}`;
    function choose(at: OcrCell, value: string) {
        if (editing) return;
        setSelected(at);
        setDraft(value);
    }
    function accept() {
        if (busy || !selected) return;
        const next = [...source];
        const block = source[selected.block];
        if (block.kind === "paragraph") next[selected.block] = { ...block, text: draft };
        else {
            const rows = block.rows.map((row) => [...row]);
            rows[selected.row!][selected.column] = draft;
            next[selected.block] = { ...block, rows };
        }
        if (
            draft !==
            (block.kind === "paragraph" ? block.text : block.rows[selected.row!][selected.column])
        )
            onChange(next);
        const checked = new Set([...reviewed, selected.key]);
        onReviewedChange([...checked]);
        setEditing(false);
        const following = nextReviewCell(reviewCells(next), selected.key, checked);
        if (following) {
            setSelected(following);
            setDraft(following.value);
        }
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
                {selected && !editing && accepted.has(key(selected)) && (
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
                    <Button
                        size="sm"
                        isDisabled={busy || !selected || (complete && !editing)}
                        onPress={accept}
                    >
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
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1">
                <p className="text-muted text-xs" role="status">
                    Проверено ячеек: {acceptedCount} / {cells.length}
                </p>
                <Button
                    size="sm"
                    variant="tertiary"
                    aria-label="Принять все на странице"
                    isDisabled={busy || editing || complete}
                    onPress={() => onReviewedChange(cells.map((cell) => cell.key))}
                >
                    <span aria-hidden className="min-[40rem]:hidden">
                        Принять все
                    </span>
                    <span aria-hidden className="hidden min-[40rem]:inline">
                        Принять все на странице
                    </span>
                </Button>
            </div>
            {complete && (
                <p role="status" className="sr-only">
                    Ячейки проверены. Подтвердите сверку всей страницы ниже.
                </p>
            )}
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
                                            const at: OcrCell = {
                                                block: blockIndex,
                                                row: block.kind === "table" ? rowIndex : null,
                                                column: col,
                                                address: `${letter(col)}${start + rowIndex + 1}`,
                                                key: `${blockIndex}:${block.kind === "table" ? rowIndex : null}:${col}`,
                                                value: cell,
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
                                                        data-ocr-cell={at.key}
                                                        data-reviewed={
                                                            accepted.has(at.key) ? "true" : "false"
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
