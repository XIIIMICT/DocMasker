"use client";

import { Button, Card, Chip, Modal } from "@heroui/react";
import { useState } from "react";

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
export type ManualMoneySelection = {
    sheet: string;
    row: number;
    column: number;
    start?: number;
    end?: number;
    value?: string;
};
export type MoneyExportReview = {
    manual?: ManualMoneySelection[];
    source_sha256: string;
    decisions: { id: string; decision: Decision }[];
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

/** Show original code-point ranges; canvas geometry cannot highlight text substrings. */
export function XlsxMoneySelection({ item }: { item: MoneyItem }) {
    const characters = Array.from(item.source_value);
    const numeric = item.source_type === "n";
    const exact = numeric || characters.slice(item.start, item.end).join("") === item.text;
    return (
        <Card variant="secondary" className="shrink-0" aria-label="Что будет замаскировано">
            <Card.Content className="gap-1 text-sm [overflow-wrap:anywhere]">
                <strong>
                    {item.sheet}!{item.cell}
                </strong>
                <p>
                    {numeric
                        ? "Будет заменена вся числовая ячейка."
                        : "Будет заменён только выделенный фрагмент текста."}
                </p>
                {exact ? (
                    <p className="whitespace-pre-wrap" aria-label="Исходный фрагмент суммы">
                        {numeric ? null : characters.slice(0, item.start).join("")}
                        <mark className="bg-warning/20 text-foreground">
                            {numeric ? item.source_value : item.text}
                        </mark>
                        {numeric ? null : characters.slice(item.end).join("")}
                    </p>
                ) : (
                    <p role="alert" className="text-danger">
                        Не удалось точно сопоставить фрагмент. Повторите анализ оригинала.
                    </p>
                )}
                <p className="text-muted">
                    После подтверждения этот фрагмент получит маску [AMOUNT_…]. Пока решение не
                    принято, исходная книга не меняется.
                </p>
                {item.hidden ? (
                    <p role="status">
                        Место скрыто в исходной книге. Просмотрщик может его не показать; проверьте{" "}
                        {item.sheet}!{item.cell} в Excel.
                    </p>
                ) : null}
            </Card.Content>
        </Card>
    );
}

/** Bulk acceptance is an explicit action after listing all affected occurrences. */
export function XlsxMoneyBulkAction({
    report,
    decisions,
    conflicts,
    busy,
    onAccept,
}: {
    report?: MoneyReview;
    decisions: Record<string, Decision>;
    conflicts: Set<string>;
    busy: boolean;
    onAccept: (ids: string[]) => void;
}) {
    const [listed, setListed] = useState<MoneyItem[] | null>(null);
    const pending = (report?.candidates ?? []).filter(
        (item) => (decisions[item.id] ?? "pending") === "pending" && !conflicts.has(item.id),
    );
    const currentIds = new Set(pending.map((item) => item.id));
    const stillCurrent = listed?.every((item) => currentIds.has(item.id)) ?? false;
    return (
        <>
            <Button
                fullWidth
                variant="secondary"
                isDisabled={busy || !pending.length}
                onPress={() => setListed(pending)}
            >
                Принять все оставшиеся суммы ({pending.length})
            </Button>
            <Modal
                isOpen={listed !== null}
                onOpenChange={(open) => {
                    if (!open) setListed(null);
                }}
            >
                <Modal.Backdrop>
                    <Modal.Container size="lg">
                        <Modal.Dialog aria-label="Принять оставшиеся суммы">
                            <Modal.CloseTrigger aria-label="Закрыть список сумм" />
                            <Modal.Header>
                                <Modal.Heading>
                                    Принять оставшиеся суммы: {listed?.length ?? 0}
                                </Modal.Heading>
                            </Modal.Header>
                            <Modal.Body className="max-h-[55vh] gap-3 overflow-auto text-sm">
                                <p>
                                    Будут подтверждены только перечисленные вхождения. Отклонённые
                                    суммы, конфликты и расчётные ячейки не меняются. Повторы
                                    перечислены отдельно. Перед выгрузкой потребуется проверить план
                                    изменений расчётов и диаграмм.
                                </p>
                                <ul className="list-disc space-y-2 pl-5">
                                    {listed?.map((item) => (
                                        <li key={item.id} className="[overflow-wrap:anywhere]">
                                            <strong>
                                                {item.sheet}!{item.cell}
                                            </strong>{" "}
                                            · {item.text} · {ROLES[item.role] ?? ROLES.other} ·{" "}
                                            {item.currency ?? "валюта не определена"}
                                            {item.hidden ? " · скрытое место" : ""}
                                            {item.warnings.length ? (
                                                <p className="text-warning">
                                                    {item.warnings.join(" · ")}
                                                </p>
                                            ) : null}
                                        </li>
                                    ))}
                                </ul>
                                {!stillCurrent ? (
                                    <p role="alert">
                                        Список изменился. Закройте окно и проверьте актуальные
                                        суммы.
                                    </p>
                                ) : null}
                            </Modal.Body>
                            <Modal.Footer>
                                <Button variant="tertiary" slot="close">
                                    Отмена
                                </Button>
                                <Button
                                    isDisabled={busy || !listed?.length || !stillCurrent}
                                    onPress={() => {
                                        if (listed && stillCurrent) {
                                            onAccept(listed.map((item) => item.id));
                                            setListed(null);
                                        }
                                    }}
                                >
                                    Подтвердить перечисленные суммы
                                </Button>
                            </Modal.Footer>
                        </Modal.Dialog>
                    </Modal.Container>
                </Modal.Backdrop>
            </Modal>
        </>
    );
}

/** Display adapter; export uses a separate, source-bound monetary payload. */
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
        origin: item.id.startsWith("money:manual:") ? "manual" : "automatic",
    };
}

export function XlsxMoneyReview({
    report,
    decisions,
    selectedId,
    busy,
    onSelect,
    onDecision,
    conflicts = new Set<string>(),
}: {
    report?: MoneyReview;
    decisions: Record<string, Decision>;
    selectedId: string | null;
    busy: boolean;
    onSelect: (item: MoneyItem) => void;
    onDecision: (id: string, decision: Decision) => void;
    conflicts?: Set<string>;
}) {
    return (
        <Card.Content
            className="min-h-0 gap-3 overflow-auto"
            aria-label="Рецензирование сумм Excel"
        >
            <Card.Description>
                Повторы проверяются независимо. Расчётные ячейки показаны отдельно.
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
                                data-money-id={item.id}
                                onMouseEnter={() => onSelect(item)}
                                onClick={(event) => {
                                    if (!(event.target as HTMLElement).closest("button"))
                                        onSelect(item);
                                }}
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
                                    {conflicts.has(item.id) ? (
                                        <p role="alert" className="text-danger">
                                            Конфликт с другим активным фрагментом. Проверьте границы
                                            и отклоните лишнюю находку.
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
                                        isDisabled={busy || conflicts.has(item.id)}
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
