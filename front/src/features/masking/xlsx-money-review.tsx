"use client";

import { Button, Card, Chip } from "@heroui/react";

import type { Decision, XlsxProposal } from "./xlsx-review-data";

export type MoneyItem = {
    id: string;
    kind: "amount";
    sheet: string;
    cell: string;
    row: number;
    column: number;
    text: string;
    start: number;
    end: number;
    source_value: string;
    source_type: string;
    display_value: string;
    number_format: string;
    num_fmt_id: number;
    heading: string;
    unit: string | null;
    display_divisor: string;
    locale: string | null;
    normalized_amount: string | null;
    currency: string | null;
    role: string;
    reason: string;
    hidden: boolean;
    decision: "pending";
    warnings: string[];
};
export type MoneyObservation = {
    id: string;
    kind: string;
    sheet: string;
    cell: string;
    hidden?: boolean;
    cached_value?: string | null;
    cache_status?: "missing" | "error" | "saved";
    warnings: string[];
};
export type MoneyReview = {
    source_sha256: string;
    candidates: MoneyItem[];
    observations: MoneyObservation[];
    coverage: {
        sheet: string;
        state: string;
        checked_cells: number;
        hidden_rows: number;
        hidden_columns: number;
        status: string;
        limitations: string[];
    }[];
};
const ROLES: Record<string, string> = {
    unit_price: "Цена за единицу",
    line_amount: "Сумма строки",
    vat_amount: "Сумма НДС",
    total: "Итог",
    other: "Прочая сумма",
    money: "Прочая сумма",
    base: "Прочая сумма",
    advance: "Прочая сумма",
    discount: "Прочая сумма",
};
const STATUS = { pending: "На проверке", accepted: "Подтверждена", rejected: "Отклонена" };

/** A display-only adapter; its id is deliberately invalid for masking APIs. */
export function moneyPreviewProposal(item: MoneyItem, decision: Decision): XlsxProposal {
    return {
        id: item.id,
        sheet: item.sheet,
        cell: item.cell,
        row: item.row,
        column: item.column,
        value: item.source_value,
        text: item.text,
        start: item.start,
        end: item.end,
        label: "amount",
        decision,
        assigned: false,
    };
}

export function XlsxMoneyReview({
    report,
    decisions,
    selectedId,
    busy,
    onSelect,
    onDecision,
}: {
    report?: MoneyReview;
    decisions: Record<string, Decision>;
    selectedId: string | null;
    busy: boolean;
    onSelect: (item: MoneyItem) => void;
    onDecision: (id: string, decision: Decision) => void;
}) {
    return (
        <Card.Content
            className="min-h-0 gap-3 overflow-auto"
            aria-label="Рецензирование сумм Excel"
        >
            <Card.Title>Поиск сумм. Книга не изменяется</Card.Title>
            <Card.Description>
                Решения относятся только к проверке сумм. Они не создают маски и ключи YAML и не
                изменяют экспорт.
            </Card.Description>
            {busy || !report ? (
                <>
                    <p role="status">Готовим анализ сумм…</p>
                    <Button isDisabled>Подтвердить</Button>
                </>
            ) : (
                <>
                    <p className="text-muted text-sm">
                        Найдено: {report.candidates.length} · На проверке:{" "}
                        {
                            report.candidates.filter(
                                (i) => !decisions[i.id] || decisions[i.id] === "pending",
                            ).length
                        }
                    </p>
                    {report.candidates.map((item) => {
                        const decision = decisions[item.id] ?? "pending";
                        return (
                            <Card
                                key={item.id}
                                variant={selectedId === item.id ? "secondary" : "default"}
                                className="shrink-0"
                                aria-label={`Сумма ${item.sheet}!${item.cell}`}
                            >
                                <Card.Header>
                                    <Button
                                        variant="ghost"
                                        onPress={() => onSelect(item)}
                                        className="h-auto text-left whitespace-normal"
                                        aria-pressed={selectedId === item.id}
                                    >
                                        {item.sheet}!{item.cell} · {item.text}
                                    </Button>
                                    <Chip
                                        size="sm"
                                        variant="soft"
                                        color={
                                            decision === "accepted"
                                                ? "success"
                                                : decision === "rejected"
                                                  ? "danger"
                                                  : "warning"
                                        }
                                    >
                                        {STATUS[decision]}
                                    </Chip>
                                </Card.Header>
                                <Card.Content className="gap-1 text-sm">
                                    <p>
                                        {ROLES[item.role] ?? ROLES.other} · Валюта:{" "}
                                        {item.currency ?? "не определена"}
                                    </p>
                                    <p>
                                        В ячейке: {item.display_value} · хранится:{" "}
                                        {item.source_value}
                                    </p>
                                    {item.unit ? (
                                        <p>
                                            Единица колонки / формата: {item.unit}
                                            {item.currency ? ` ${item.currency}` : ""}
                                        </p>
                                    ) : null}
                                    <p>
                                        Нормализованная сумма:{" "}
                                        {item.normalized_amount ?? "не определена"}
                                    </p>
                                    <p>
                                        Основание: {item.reason}
                                        {item.heading ? ` · ${item.heading}` : ""}
                                    </p>
                                    <p className="text-muted">
                                        Формат: {item.number_format} · ID {item.num_fmt_id} ·
                                        Локаль: {item.locale ?? "не задана"}
                                    </p>
                                    {item.hidden ? (
                                        <p role="status">
                                            Место скрыто в исходной книге. Просмотрщик может его не
                                            отобразить. Проверьте {item.sheet}!{item.cell} в Excel.
                                        </p>
                                    ) : null}
                                    {item.warnings.map((w, index) => (
                                        <p key={index} className="text-warning">
                                            {w}
                                        </p>
                                    ))}
                                </Card.Content>
                                <Card.Footer>
                                    <Button
                                        size="sm"
                                        isDisabled={busy}
                                        onPress={() => onDecision(item.id, "accepted")}
                                    >
                                        Подтвердить
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="danger-soft"
                                        isDisabled={busy}
                                        onPress={() => onDecision(item.id, "rejected")}
                                    >
                                        Отклонить
                                    </Button>
                                </Card.Footer>
                            </Card>
                        );
                    })}
                    {!report.candidates.length ? (
                        <p>Сумм не найдено. Охват проверки указан ниже.</p>
                    ) : null}
                    {report.observations.map((item) => (
                        <Card key={item.id} variant="secondary" className="shrink-0">
                            <Card.Header>
                                <Card.Title>
                                    {item.sheet}!{item.cell} ·{" "}
                                    {item.kind === "formula"
                                        ? "Расчётная ячейка"
                                        : "Требует проверки"}
                                </Card.Title>
                            </Card.Header>
                            <Card.Content className="gap-1 text-sm">
                                {item.kind === "formula" ? (
                                    <p>
                                        {item.cache_status === "missing"
                                            ? "Сохранённого значения нет"
                                            : item.cache_status === "error"
                                              ? `Значение недоступно: ${item.cached_value}`
                                              : `Сохранённое значение, актуальность не проверена: ${item.cached_value}`}
                                    </p>
                                ) : null}
                                {item.warnings.map((w, index) => (
                                    <p key={index}>{w}</p>
                                ))}
                            </Card.Content>
                        </Card>
                    ))}
                    <Card variant="secondary" className="shrink-0">
                        <Card.Header>
                            <Card.Title>Охват проверки сумм</Card.Title>
                        </Card.Header>
                        <Card.Content className="gap-2 text-sm">
                            {report.coverage.map((sheet) => (
                                <div key={sheet.sheet}>
                                    <strong>
                                        {sheet.sheet} ·{" "}
                                        {sheet.state === "visible"
                                            ? "обычный лист"
                                            : "скрытый лист"}
                                    </strong>
                                    <p>
                                        Проверено ячеек: {sheet.checked_cells} · скрытых строк:{" "}
                                        {sheet.hidden_rows} · скрытых групп колонок:{" "}
                                        {sheet.hidden_columns}
                                    </p>
                                    {sheet.limitations.map((text, index) => (
                                        <p key={index}>{text}</p>
                                    ))}
                                </div>
                            ))}
                        </Card.Content>
                    </Card>
                </>
            )}
        </Card.Content>
    );
}
