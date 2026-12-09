"use client";

import { Card, Chip, Disclosure, Label, Meter } from "@heroui/react";

import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { Button } from "@/shared/ui/button";

type QualityProposal = {
    label: string;
    decision: "pending" | "accepted" | "rejected";
    origin?: "automatic" | "manual";
    manuallyCorrected?: boolean;
    dictionary_match?: boolean;
};

type LabelStats = {
    label: string;
    automatic: number;
    corrected: number;
    added: number;
    accepted: number;
    rejected: number;
    pending: number;
};

function summarize(proposals: QualityProposal[]) {
    const byLabel = new Map<string, LabelStats>();
    for (const proposal of proposals) {
        const stats = byLabel.get(proposal.label) ?? {
            label:
                LABEL_CATALOGUE.find((item) => item.id === proposal.label)?.title ?? proposal.label,
            automatic: 0,
            corrected: 0,
            added: 0,
            accepted: 0,
            rejected: 0,
            pending: 0,
        };
        if (proposal.origin === "manual") stats.added += 1;
        else if (proposal.manuallyCorrected) stats.corrected += 1;
        else stats.automatic += 1;
        stats[proposal.decision] += 1;
        byLabel.set(proposal.label, stats);
    }

    const rows = [...byLabel.values()].sort((a, b) => a.label.localeCompare(b.label, "ru"));
    return {
        rows,
        automatic: proposals.filter((item) => item.origin !== "manual" && !item.manuallyCorrected)
            .length,
        corrected: proposals.filter((item) => item.origin !== "manual" && item.manuallyCorrected)
            .length,
        added: proposals.filter((item) => item.origin === "manual").length,
        accepted: proposals.filter((item) => item.decision === "accepted").length,
        rejected: proposals.filter((item) => item.decision === "rejected").length,
        pending: proposals.filter((item) => item.decision === "pending").length,
        dictionaryMatches: proposals.filter((item) => item.dictionary_match).length,
    };
}

export function ReviewQualitySummary({ proposals }: { proposals: QualityProposal[] }) {
    const stats = summarize(proposals);
    const metrics = [
        {
            id: "automatic",
            label: "Система, без ручных правок",
            value: stats.automatic,
            color: "accent",
        },
        { id: "corrected", label: "Уточнено оператором", value: stats.corrected, color: "warning" },
        { id: "added", label: "Добавлено оператором", value: stats.added, color: "success" },
    ] as const;

    return (
        <Card
            className="review-quality"
            variant="secondary"
            aria-label="Статистика проверки документа"
        >
            <Card.Header className="review-quality__header">
                <Card.Title>Статистика обработки</Card.Title>
                <Card.Description>{proposals.length} вхождений в документе</Card.Description>
            </Card.Header>
            <Card.Content className="review-quality__content">
                <div className="review-quality__chart" aria-label="Состав предложений">
                    {metrics.map((metric) => (
                        <Meter
                            key={metric.id}
                            aria-label={metric.label}
                            className="review-quality__meter"
                            color={metric.color}
                            maxValue={Math.max(proposals.length, 1)}
                            size="sm"
                            value={metric.value}
                            valueLabel={String(metric.value)}
                        >
                            <div className="review-quality__meter-heading">
                                <Label>{metric.label}</Label>
                                <Meter.Output className="review-quality__meter-output" />
                            </div>
                            <Meter.Track>
                                <Meter.Fill />
                            </Meter.Track>
                        </Meter>
                    ))}
                </div>
                <div className="review-quality__decisions" aria-label="Решения оператора">
                    <Chip color="success" size="sm" variant="soft">
                        Принято {stats.accepted}
                    </Chip>
                    <Chip color="danger" size="sm" variant="soft">
                        Отклонено {stats.rejected}
                    </Chip>
                    {stats.pending ? (
                        <Chip color="warning" size="sm" variant="soft">
                            На проверке {stats.pending}
                        </Chip>
                    ) : null}
                    <Chip color="accent" size="sm" variant="soft">
                        По словарю {stats.dictionaryMatches}
                    </Chip>
                </div>
                <Disclosure className="review-quality__details">
                    <Disclosure.Heading>
                        <Button
                            className="review-quality__summary"
                            slot="trigger"
                            variant="tertiary"
                        >
                            Разбивка по типам данных
                            <Chip size="sm" variant="soft">
                                {stats.rows.length}
                            </Chip>
                            <Disclosure.Indicator />
                        </Button>
                    </Disclosure.Heading>
                    <Disclosure.Content>
                        <Disclosure.Body className="review-quality__breakdown">
                            {stats.rows.length ? (
                                <div className="review-quality__table-wrap">
                                    <table className="review-quality__table">
                                        <thead>
                                            <tr>
                                                <th scope="col">Тип</th>
                                                <th scope="col">Система</th>
                                                <th scope="col">Уточнено</th>
                                                <th scope="col">Добавлено</th>
                                                <th scope="col">Принято</th>
                                                <th scope="col">Отклонено</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {stats.rows.map((row) => (
                                                <tr key={row.label}>
                                                    <th scope="row">{row.label}</th>
                                                    <td>{row.automatic}</td>
                                                    <td>{row.corrected}</td>
                                                    <td>{row.added}</td>
                                                    <td>{row.accepted}</td>
                                                    <td>{row.rejected}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <p>В документе нет предложений.</p>
                            )}
                        </Disclosure.Body>
                    </Disclosure.Content>
                </Disclosure>
                <p className="review-quality__note">
                    Показаны этапы обработки, а не оценка точности детектора.
                </p>
            </Card.Content>
        </Card>
    );
}
