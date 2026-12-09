"use client";

import { Chip, Label, TextArea } from "@heroui/react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/shared/ui/button";

import {
    columnLetter as letter,
    nextReviewCell,
    reviewCells,
    type OcrBlock,
    type OcrCell,
} from "./ocr-cell-review";
export type { OcrBlock } from "./ocr-cell-review";
import {
    applyAutoTextPatches,
    autoTextIdentity,
    checkAutomaticPage,
    type AutoTextPatch,
} from "./ocr-auto-page";
import { OcrSpelling } from "./ocr-spelling";

/** Correct recognized cell text before the separate masking review. */
export function OcrPageEditor({
    page,
    blocks,
    busy,
    reviewed,
    onReviewedChange,
    onChange,
    onEditingChange,
    onSelectionChange,
    spellingEnabled = false,
    autoCorrect = false,
    automaticPage = false,
    autoPatches = [],
    onAutoPatchesChange,
    sourceWords = [],
}: {
    page: number;
    blocks: OcrBlock[];
    busy: boolean;
    reviewed: string[];
    onReviewedChange: (keys: string[]) => void;
    onChange: (blocks: OcrBlock[]) => void;
    onEditingChange: (editing: boolean) => void;
    onSelectionChange?: (cell: OcrCell | null) => void;
    spellingEnabled?: boolean;
    autoCorrect?: boolean;
    automaticPage?: boolean;
    autoPatches?: AutoTextPatch[];
    onAutoPatchesChange?: (patches: AutoTextPatch[]) => void;
    sourceWords?: { id: number; text: string }[];
}) {
    const [selected, setSelected] = useState<OcrCell | null>(null);
    const [draft, setDraft] = useState("");
    const [editing, setEditing] = useState(false);
    const [automaticallyEdited, setAutomaticallyEdited] = useState(false);
    const automaticallyHandled = useRef(new Set<string>());
    const checkedAutomaticCells = useRef(new Set<string>());
    const [pageCheck, setPageCheck] = useState<"idle" | "checking" | "ready" | "error" | "limited">(
        "idle",
    );
    const runtime = useRef({
        blocks,
        editing,
        selected,
        onChange,
        onReviewedChange,
        reviewed,
        onAutoPatchesChange,
        autoPatches,
    });
    runtime.current = {
        blocks,
        editing,
        selected,
        onChange,
        onReviewedChange,
        reviewed,
        onAutoPatchesChange,
        autoPatches,
    };
    useEffect(() => {
        if (!autoCorrect) {
            automaticallyHandled.current.clear();
            checkedAutomaticCells.current.clear();
        }
    }, [autoCorrect]);
    useEffect(() => {
        if (!automaticPage || busy || editing) {
            setPageCheck("idle");
            return;
        }
        const controller = new AbortController();
        setPageCheck("checking");
        checkAutomaticPage(blocks, checkedAutomaticCells.current, controller.signal)
            .then((result) => {
                if (
                    controller.signal.aborted ||
                    runtime.current.blocks !== blocks ||
                    runtime.current.editing
                )
                    return;
                for (const key of result.checked) checkedAutomaticCells.current.add(key);
                for (const patch of result.patches)
                    checkedAutomaticCells.current.add(autoTextIdentity(patch.key, patch.after));
                setPageCheck(result.skipped ? "limited" : "ready");
                if (!result.patches.length) return;
                const current = runtime.current;
                const history = new Map(current.autoPatches.map((patch) => [patch.key, patch]));
                for (const patch of result.patches)
                    history.set(patch.key, {
                        ...patch,
                        before: history.get(patch.key)?.before ?? patch.before,
                    });
                current.onAutoPatchesChange?.([...history.values()]);
                const changed = new Set(result.patches.map((patch) => patch.key));
                current.onReviewedChange(current.reviewed.filter((key) => !changed.has(key)));
                const next = applyAutoTextPatches(blocks, result.patches);
                current.onChange(next);
                const replacement =
                    current.selected &&
                    result.patches.find((patch) => patch.key === current.selected!.key);
                if (current.selected && replacement) {
                    setDraft(replacement.after);
                    setSelected({ ...current.selected, value: replacement.after });
                }
            })
            .catch(() => {
                if (!controller.signal.aborted) setPageCheck("error");
            });
        return () => controller.abort();
    }, [blocks, automaticPage, busy, editing]);
    const accepted = new Set(reviewed);
    const source: OcrBlock[] = blocks.length ? blocks : [{ kind: "paragraph", text: "" }];
    const cells = reviewCells(source);
    const cellIndex = new Map(cells.map((cell) => [cell.key, cell]));
    const acceptedCount = cells.filter((cell) => accepted.has(cell.key)).length;
    const complete = acceptedCount === cells.length;
    const sourceIndex = new Map(sourceWords.map((word) => [word.id, word.text]));
    const sourceText = selected?.sourceIds?.map((id) => sourceIndex.get(id) ?? "").join(" ");
    const selectedValue = selected ? cellIndex.get(selected.key)?.value : undefined;
    useEffect(() => {
        // Whole-document acceptance may correct this cell without changing its
        // source identity. Refresh the saved field, never an unsaved manual edit.
        if (!editing && selectedValue !== undefined) setDraft(selectedValue);
    }, [selectedValue, selected?.key, editing]);
    const input = useRef<HTMLTextAreaElement>(null);
    const grid = useRef<HTMLDivElement>(null);
    useEffect(() => {
        onSelectionChange?.(selected);
    }, [selected, onSelectionChange]);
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
        onEditingChange(editing || (automaticPage && pageCheck === "checking"));
        if (editing) input.current?.focus();
        return () => onEditingChange(false);
    }, [editing, automaticPage, pageCheck, onEditingChange]);
    const columns = Math.max(1, ...source.map((b) => (b.kind === "table" ? b.rows[0].length : 1)));
    const key = (at: Pick<OcrCell, "block" | "row" | "column">) =>
        `${at.block}:${at.row}:${at.column}`;
    function choose(at: OcrCell, value: string) {
        if (editing) return;
        setAutomaticallyEdited(false);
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
        setAutomaticallyEdited(false);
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
        setAutomaticallyEdited(false);
    }
    let offset = 0;
    return (
        <section
            className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
            aria-label="Правка распознанных ячеек"
        >
            <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2">
                <Label>
                    {selected ? `Ячейка ${selected.address}` : "Выберите ячейку в таблице"}
                </Label>
                {editing && (
                    <Chip size="sm" variant="soft">
                        Не сохранено
                    </Chip>
                )}
                {selected && !editing && accepted.has(key(selected)) && (
                    <Chip size="sm" variant="soft">
                        Проверена
                    </Chip>
                )}
                <p className="text-muted text-xs" role="status">
                    <span className="sr-only min-[40rem]:not-sr-only">Проверено ячеек: </span>
                    {acceptedCount} / {cells.length}
                </p>
                <div className="flex min-w-0 flex-wrap gap-1">
                    <Button
                        size="sm"
                        className="px-2"
                        variant="tertiary"
                        isDisabled={busy || !selected || editing}
                        onPress={() => setEditing(true)}
                    >
                        Заменить
                    </Button>
                    <Button
                        size="sm"
                        className="px-2"
                        isDisabled={
                            busy || pageCheck === "checking" || !selected || (complete && !editing)
                        }
                        onPress={accept}
                    >
                        Принять
                    </Button>
                    <Button
                        size="sm"
                        className="px-2"
                        variant="secondary"
                        aria-label="Принять все на странице"
                        isDisabled={busy || pageCheck === "checking" || editing || complete}
                        onPress={() => onReviewedChange(cells.map((cell) => cell.key))}
                    >
                        <span aria-hidden className="min-[40rem]:hidden">
                            Принять все
                        </span>
                        <span aria-hidden className="hidden min-[40rem]:inline">
                            Принять все на странице
                        </span>
                    </Button>
                    {editing && (
                        <Button
                            size="sm"
                            className="px-2"
                            variant="ghost"
                            isDisabled={busy || !editing}
                            onPress={cancel}
                        >
                            Отменить
                        </Button>
                    )}
                </div>
            </div>
            {selected?.uncertain && (
                <p role="alert" className="text-warning text-xs">
                    Колонка не определена. Это строка OCR в колонке A, а не восстановленная строка
                    таблицы. Сверьте её со сканом.
                </p>
            )}
            <TextArea
                ref={input}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                autoComplete="off"
                rows={1}
                className="max-h-24 min-h-10 shrink-0 min-[40rem]:min-h-14"
                aria-label="Значение ячейки OCR"
                value={draft}
                readOnly={!editing}
                disabled={busy || !selected}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === "Escape") cancel();
                }}
            />
            {selected && spellingEnabled && (
                <OcrSpelling
                    key={selected.key}
                    text={draft}
                    busy={busy}
                    sourceText={sourceText}
                    autoApply={
                        autoCorrect &&
                        (!automaticPage || editing) &&
                        !automaticallyHandled.current.has(`${selected.key}:${draft}`)
                    }
                    onEdit={(value, automatic) => {
                        if (automatic) {
                            automaticallyHandled.current.add(`${selected.key}:${draft}`);
                            setAutomaticallyEdited(true);
                        }
                        setDraft(value);
                        setEditing(true);
                        requestAnimationFrame(() => input.current?.focus());
                    }}
                />
            )}
            {automaticallyEdited && (
                <p role="status" className="text-accent shrink-0 text-xs">
                    Опечатки исправлены автоматически в черновике. Проверьте и нажмите «Принять» или
                    «Отменить».
                </p>
            )}
            {((automaticPage &&
                (pageCheck === "checking" || pageCheck === "error" || pageCheck === "limited")) ||
                autoPatches.length > 0) && (
                <div className="flex shrink-0 flex-wrap items-center gap-1 text-xs">
                    <p role="status" className="text-muted min-w-0 flex-1">
                        <span className="hidden min-[40rem]:inline">
                            {pageCheck === "checking"
                                ? "Автоматически проверяем текст всех ячеек страницы…"
                                : pageCheck === "error"
                                  ? "Автопроверка страницы недоступна. Сверьте текст вручную."
                                  : pageCheck === "limited"
                                    ? "Часть текста вне лимита проверки. Сверьте со сканом."
                                    : `Текст страницы проверен по правилам опечаток. Исправлено ячеек: ${autoPatches.length}.`}
                        </span>
                        <span className="min-[40rem]:hidden">
                            {pageCheck === "checking"
                                ? "Проверяем текст…"
                                : pageCheck === "error"
                                  ? "Автопроверка недоступна"
                                  : pageCheck === "limited"
                                    ? "Проверка неполная"
                                    : `Исправлено: ${autoPatches.length}`}
                        </span>
                    </p>
                    {autoPatches.length > 0 && (
                        <Button
                            size="sm"
                            variant="tertiary"
                            aria-label="Отменить автоисправления"
                            isDisabled={busy || editing || pageCheck === "checking"}
                            onPress={() => {
                                const next = applyAutoTextPatches(blocks, autoPatches, true);
                                for (const patch of autoPatches) {
                                    checkedAutomaticCells.current.add(
                                        autoTextIdentity(patch.key, patch.before),
                                    );
                                    automaticallyHandled.current.add(
                                        `${patch.key}:${patch.before}`,
                                    );
                                }
                                onChange(next);
                                onAutoPatchesChange?.([]);
                                if (selected) {
                                    const restored = reviewCells(next).find(
                                        (cell) => cell.key === selected.key,
                                    );
                                    if (restored) {
                                        setSelected(restored);
                                        setDraft(restored.value);
                                    }
                                }
                            }}
                        >
                            <span className="hidden min-[40rem]:inline">
                                Отменить автоисправления
                            </span>
                            <span className="min-[40rem]:hidden">Отменить правки</span>
                        </Button>
                    )}
                </div>
            )}
            {spellingEnabled && (
                <p
                    className="text-muted hidden shrink-0 text-xs min-[40rem]:block"
                    aria-label="Исходный OCR ячейки"
                >
                    Исходный OCR:{" "}
                    {sourceText ||
                        (selected?.sourceBox
                            ? "Пустая область скана"
                            : "Точная привязка слов недоступна; сверьте по скану")}
                </p>
            )}
            {complete && (
                <p role="status" className="text-success shrink-0 text-xs">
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
                                            if (
                                                block.kind === "table" &&
                                                block.absent_cells?.some(
                                                    ([r, c]) => r === rowIndex && c === col,
                                                )
                                            )
                                                return (
                                                    <td
                                                        key={col}
                                                        aria-label="Вне границ таблицы"
                                                        className="border-border border"
                                                    />
                                                );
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
                                                sourceBox: cellIndex.get(
                                                    `${blockIndex}:${block.kind === "table" ? rowIndex : null}:${col}`,
                                                )?.sourceBox,
                                                sourceIds: cellIndex.get(
                                                    `${blockIndex}:${block.kind === "table" ? rowIndex : null}:${col}`,
                                                )?.sourceIds,
                                                uncertain:
                                                    block.kind === "paragraph" &&
                                                    block.placement_status === "unresolved",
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
