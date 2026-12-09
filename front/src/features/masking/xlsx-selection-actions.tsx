"use client";

import { Card, Dropdown, Label, Menu, Popover, Spinner } from "@heroui/react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { Button } from "@/shared/ui/button";

import {
    axisTitle,
    sameAxis,
    type XlsxAssignment,
    type XlsxCellRange,
    type XlsxTarget,
    type XlsxTextTarget,
} from "./xlsx-review-data";

export type AssignXlsx = (target: XlsxTarget, label: string | null) => void;

export function XlsxTargetMenu({
    target,
    assignments,
    onAssign,
    allowedTypes,
    disabled,
    children,
    isOpen,
    onOpenChange,
}: {
    target: XlsxTarget;
    assignments: XlsxAssignment[];
    onAssign: AssignXlsx;
    allowedTypes?: string[];
    disabled: boolean;
    children: ReactNode;
    isOpen?: boolean;
    onOpenChange?: (open: boolean) => void;
}) {
    const label = axisTitle(target);
    const current = assignments.find((item) => sameAxis(item, target));
    return (
        <Dropdown isOpen={isOpen} onOpenChange={onOpenChange}>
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
                    {LABEL_CATALOGUE.filter(
                        (item) =>
                            (item.id !== "amount" ||
                                target.axis === "text" ||
                                (target.axis === "range" &&
                                    target.top === target.bottom &&
                                    target.left === target.right)) &&
                            (!allowedTypes || allowedTypes.includes(item.id)),
                    ).map((item) => (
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

type CellData = { value: string; editable: boolean };
type TextMenu = { target: XlsxTextTarget; text: string; x: number; y: number };

export function XlsxCellTextSelection({
    file,
    sessionId,
    target,
    onAssign,
    allowedTypes,
    busy,
}: {
    file: File;
    sessionId: string | null;
    target: XlsxCellRange;
    onAssign: AssignXlsx;
    allowedTypes?: string[];
    busy: boolean;
}) {
    const [cell, setCell] = useState<CellData | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [menu, setMenu] = useState<TextMenu | null>(null);
    const [retry, setRetry] = useState(0);
    const textRef = useRef<HTMLParagraphElement>(null);
    const { sheet, top: row, left: column } = target;

    useEffect(() => {
        const controller = new AbortController();
        setCell(null);
        setMenu(null);
        setError(null);
        const timer = window.setTimeout(() => {
            const form = new FormData();
            if (sessionId) form.append("session_id", sessionId);
            else form.append("file", file, file.name);
            form.append("sheet", sheet);
            form.append("row", String(row));
            form.append("column", String(column));
            void fetch("/api/preview-xlsx", {
                method: "POST",
                body: form,
                signal: controller.signal,
            })
                .then(async (response) => {
                    if (!response.ok) throw new Error("Не удалось прочитать выбранную ячейку.");
                    return response.json() as Promise<{ selected_cell: CellData }>;
                })
                .then((data) => {
                    if (!controller.signal.aborted) setCell(data.selected_cell);
                })
                .catch(() => {
                    if (!controller.signal.aborted)
                        setError("Не удалось прочитать выбранную ячейку.");
                });
        }, 140);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [file, sessionId, sheet, row, column, retry]);

    function selectText(event: MouseEvent<HTMLParagraphElement>) {
        if (busy || !cell?.editable) return;
        const selection = window.getSelection();
        const paragraph = textRef.current;
        if (!paragraph || !selection || selection.isCollapsed || !selection.rangeCount) return;
        const range = selection.getRangeAt(0);
        if (!paragraph.contains(range.startContainer) || !paragraph.contains(range.endContainer))
            return;
        const before = document.createRange();
        before.selectNodeContents(paragraph);
        before.setEnd(range.startContainer, range.startOffset);
        const start = Array.from(before.toString()).length;
        const text = range.toString();
        const end = start + Array.from(text).length;
        if (!text.trim() || Array.from(cell.value).slice(start, end).join("") !== text) return;
        event.preventDefault();
        setMenu({
            target: { sheet, axis: "text", row, column, start, end, value: cell.value },
            text,
            x: event.clientX,
            y: event.clientY,
        });
    }

    return (
        <>
            <Card variant="secondary" className="shrink-0 gap-1 p-2">
                <p className="text-muted text-xs">
                    {axisTitle(target)} · выделите слово или фрагмент ниже, чтобы выбрать сущность.
                </p>
                {error ? (
                    <div className="flex items-center gap-2">
                        <p role="alert" className="text-danger text-sm">
                            {error}
                        </p>
                        <Button
                            size="sm"
                            variant="secondary"
                            onPress={() => setRetry((value) => value + 1)}
                        >
                            Повторить
                        </Button>
                    </div>
                ) : !cell ? (
                    <p role="status" className="flex items-center gap-2 text-sm">
                        <Spinner size="sm" /> Читаем ячейку…
                    </p>
                ) : !cell.editable ? (
                    <p className="text-muted text-sm">
                        Текстовый фрагмент здесь недоступен. Числовую ячейку можно назначить суммой
                        целиком через меню «Назначить тип». Формулы не изменяются.
                    </p>
                ) : (
                    <p
                        ref={textRef}
                        aria-label="Текст выбранной ячейки"
                        className="max-h-24 overflow-auto text-sm [overflow-wrap:anywhere] whitespace-pre-wrap select-text"
                        onMouseUp={(event) => {
                            if (event.button === 0) selectText(event);
                        }}
                        onContextMenu={selectText}
                    >
                        {cell.value}
                    </p>
                )}
            </Card>
            {menu ? (
                <Popover isOpen onOpenChange={(open) => !open && setMenu(null)}>
                    <Popover.Trigger
                        className="docx-review__manual-anchor"
                        aria-label="Добавить выделенный фрагмент Excel"
                        style={{ left: menu.x, top: menu.y }}
                    />
                    <Popover.Content
                        className="docx-review__manual-popover"
                        placement="bottom start"
                    >
                        <Popover.Dialog>
                            <Popover.Heading>Добавить «{menu.text}» как…</Popover.Heading>
                            <Menu
                                aria-label="Тип чувствительных данных Excel"
                                onAction={(key) => {
                                    const target = menu.target;
                                    setMenu(null);
                                    window.getSelection()?.removeAllRanges();
                                    if (key !== "cancel") onAssign(target, String(key));
                                }}
                            >
                                {LABEL_CATALOGUE.filter(
                                    (item) => !allowedTypes || allowedTypes.includes(item.id),
                                ).map((item) => (
                                    <Menu.Item key={item.id} id={item.id}>
                                        {item.title}
                                    </Menu.Item>
                                ))}
                                <Menu.Item id="cancel">Отменить выделение</Menu.Item>
                            </Menu>
                        </Popover.Dialog>
                    </Popover.Content>
                </Popover>
            ) : null}
        </>
    );
}
