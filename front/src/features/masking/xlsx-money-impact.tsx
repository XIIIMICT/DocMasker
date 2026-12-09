import { Card, Checkbox, Chip, Label, Modal } from "@heroui/react";
import { useState } from "react";

import { Button } from "@/shared/ui/button";

import { ReviewPreparationProgress } from "./review-preparation-progress";

export type MoneyImpact = {
    status: "ready" | "blocked";
    cells: { sheet: string; cell: string; action: string }[];
    charts: { part: string; action: string; title: string }[];
    blockers: { location: string; reason: string; action: string }[];
    copies: {
        sheet: string;
        cell: string;
        reason: string;
        source_sheet: string;
        source_cell: string;
    }[];
    limitations: string[];
};

export function XlsxMoneyImpact({
    report,
    error,
    acknowledged,
    onAcknowledge,
    onRetry,
    onGenerate,
}: {
    report: MoneyImpact | null;
    error: string | null;
    acknowledged: boolean;
    onAcknowledge: (checked: boolean) => void;
    onRetry: () => void;
    onGenerate: () => void;
}) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <Card variant="secondary" className="mx-4 shrink-0" aria-label="План экспорта сумм">
                <Card.Header>
                    <Card.Title>Перед выгрузкой</Card.Title>
                    {error ? (
                        <>
                            <Card.Description role="alert">{error}</Card.Description>
                            <Button size="sm" variant="secondary" onPress={onRetry}>
                                Повторить проверку
                            </Button>
                        </>
                    ) : !report ? (
                        <ReviewPreparationProgress label="Проверяем зависимости сумм…" />
                    ) : (
                        <>
                            <Card.Description>
                                Ячеек: {report.cells.length} · диаграмм: {report.charts.length} ·
                                возможных повторов: {report.copies.length}.
                            </Card.Description>
                            <Card.Description role="status">
                                {report.status === "blocked"
                                    ? "Комплект не создан: сначала устраните причины отказа, перечисленные в плане."
                                    : acknowledged
                                      ? "План подтверждён. Нажмите «Сформировать результат», чтобы перейти к статистике и скачиванию комплекта."
                                      : "Все решения приняты. Откройте план ниже и подтвердите изменения расчётов, чтобы создать XLSX и ключи."}
                            </Card.Description>
                            {report.blockers.slice(0, 3).map((item, index) => (
                                <p key={index} className="text-danger text-sm">
                                    {item.location}: {item.reason}
                                </p>
                            ))}
                            <Chip
                                size="sm"
                                variant="soft"
                                color={
                                    report.status === "blocked"
                                        ? "danger"
                                        : acknowledged
                                          ? "success"
                                          : "accent"
                                }
                            >
                                {report.status === "blocked"
                                    ? "Выгрузка заблокирована"
                                    : acknowledged
                                      ? "План проверен"
                                      : "План подготовлен"}
                            </Chip>
                            <Button size="sm" variant="tertiary" onPress={() => setOpen(true)}>
                                {acknowledged
                                    ? "Просмотреть план"
                                    : "Посмотреть изменения и предупреждения"}
                            </Button>
                        </>
                    )}
                </Card.Header>
            </Card>
            <Modal isOpen={open} onOpenChange={setOpen}>
                <Modal.Backdrop>
                    <Modal.Container size="lg">
                        <Modal.Dialog aria-label="Изменения расчётов и диаграмм">
                            <Modal.CloseTrigger aria-label="Закрыть план" />
                            <Modal.Header>
                                <Modal.Heading>Изменения расчётов и диаграмм</Modal.Heading>
                            </Modal.Header>
                            <Modal.Body className="max-h-[55vh] gap-3 overflow-auto text-sm">
                                {report?.blockers.map((item, index) => (
                                    <p key={`b${index}`} className="text-danger">
                                        {item.location}: {item.reason} {item.action}
                                    </p>
                                ))}
                                {report?.cells.map((item, index) => (
                                    <p key={`c${index}`}>
                                        {item.sheet}!{item.cell}: {item.action}
                                    </p>
                                ))}
                                {report?.charts.map((item, index) => (
                                    <p key={`g${index}`}>
                                        Диаграмма «{item.title}»: {item.action}.
                                    </p>
                                ))}
                                {report?.copies.map((item, index) => (
                                    <p key={`r${index}`} className="text-warning">
                                        {item.sheet}!{item.cell}: {item.reason}
                                    </p>
                                ))}
                                {report?.limitations.map((item, index) => (
                                    <p key={`l${index}`} className="text-muted">
                                        {item}
                                    </p>
                                ))}
                            </Modal.Body>
                            <Modal.Footer className="flex-col gap-3">
                                {report?.status === "ready" ? (
                                    <Checkbox isSelected={acknowledged} onChange={onAcknowledge}>
                                        <Checkbox.Content>
                                            <Checkbox.Control>
                                                <Checkbox.Indicator />
                                            </Checkbox.Control>
                                            <Label>
                                                Проверил план изменений и возможные повторы
                                            </Label>
                                        </Checkbox.Content>
                                    </Checkbox>
                                ) : null}
                                {report?.status === "ready" ? (
                                    <Button
                                        fullWidth
                                        isDisabled={!acknowledged}
                                        onPress={() => {
                                            setOpen(false);
                                            onGenerate();
                                        }}
                                    >
                                        Подтвердить план и сформировать результат
                                    </Button>
                                ) : null}
                                <Button slot="close" fullWidth>
                                    Готово
                                </Button>
                            </Modal.Footer>
                        </Modal.Dialog>
                    </Modal.Container>
                </Modal.Backdrop>
            </Modal>
        </>
    );
}
