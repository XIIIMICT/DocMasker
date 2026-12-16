"use client";

import { Card, Chip } from "@heroui/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import {
    corporateConnection,
    corporateConnectionMarkdown,
    corporateReferences,
} from "@/shared/help/corporate-connection";
import backlog from "@/shared/help/security-backlog.ru.json";
import { Button } from "@/shared/ui/button";
import { ArrowLeft, Book, Download, StatsReport } from "@/shared/ui/icons";

import { SecurityGuide, SecurityLogo } from "./security-guide";

import styles from "./security-guide.module.css";

const statuses = {
    review: { label: "На согласовании", color: "warning" },
    planned: { label: "Запланировано", color: "default" },
    verify: { label: "Нужна проверка", color: "accent" },
    active: { label: "В работе", color: "accent" },
    local: { label: "Проверено локально", color: "accent" },
    complete: { label: "Подтверждено", color: "success" },
} as const;

const backlogDate = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeZone: "UTC" });

type Subpage = "corporate" | "backlog";

export function SecurityHelp() {
    const [page, setPage] = useState<Subpage | null>(null);
    const heading = useRef<HTMLHeadingElement>(null);
    const corporateTrigger = useRef<HTMLButtonElement>(null);
    const backlogTrigger = useRef<HTMLButtonElement>(null);
    const activePage = useRef<Subpage | null>(null);

    useEffect(() => {
        if (page) {
            heading.current?.focus();
        } else if (activePage.current) {
            const trigger = activePage.current === "corporate" ? corporateTrigger : backlogTrigger;
            trigger.current?.focus();
            activePage.current = null;
        }
    }, [page]);

    function open(next: Subpage) {
        activePage.current = next;
        setPage(next);
    }

    if (!page) {
        return (
            <div className="flex min-w-0 flex-col gap-4">
                <nav
                    aria-label="Страницы раздела ИБ"
                    className="mx-auto flex w-full max-w-5xl flex-wrap gap-2"
                >
                    <Button
                        ref={corporateTrigger}
                        variant="secondary"
                        onPress={() => open("corporate")}
                    >
                        <Book aria-hidden className="size-4" /> Корпоративное подключение
                    </Button>
                    <Button
                        ref={backlogTrigger}
                        variant="secondary"
                        onPress={() => open("backlog")}
                    >
                        <StatsReport aria-hidden className="size-4" /> Бэклог ИБ
                    </Button>
                </nav>
                <SecurityGuide />
            </div>
        );
    }

    const content = page === "corporate" ? corporateConnection : backlog;
    return (
        <article aria-labelledby="security-subpage-heading" className={styles.document}>
            <nav aria-label="Навигация по разделу ИБ" className="flex flex-wrap gap-2">
                <Button variant="tertiary" onPress={() => setPage(null)}>
                    <ArrowLeft aria-hidden className="size-4" /> Назад к мерам ИБ
                </Button>
                {page === "corporate" && (
                    <Button variant="secondary" onPress={downloadGuide}>
                        <Download aria-hidden className="size-4" /> Скачать инструкцию
                    </Button>
                )}
            </nav>
            <header className={page === "backlog" ? styles.hero : styles.card}>
                {page === "backlog" && <SecurityLogo />}
                <div className={styles.heroText}>
                    <h3
                        ref={heading}
                        tabIndex={-1}
                        id="security-subpage-heading"
                        className={styles.heading}
                    >
                        {content.title}
                    </h3>
                    <p className="text-muted mt-2 max-w-[75ch]">{content.intro}</p>
                </div>
            </header>
            {page === "corporate" ? <CorporateSections /> : <BacklogItems />}
        </article>
    );
}

function downloadGuide() {
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(
        new Blob([corporateConnectionMarkdown()], { type: "text/markdown; charset=utf-8" }),
    );
    anchor.download = "Каштанка — корпоративное подключение.md";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
}

function GuideCard({
    id,
    title,
    children,
    aside,
}: {
    id: string;
    title: string;
    children: ReactNode;
    aside?: ReactNode;
}) {
    return (
        <Card aria-labelledby={id} variant="secondary" className="border-border min-w-0 border">
            <Card.Header className="flex flex-row flex-wrap items-center justify-between gap-2">
                <h4 id={id} className="min-w-0 text-base font-semibold">
                    {title}
                </h4>
                {aside}
            </Card.Header>
            <Card.Content className="flex flex-col gap-3">{children}</Card.Content>
        </Card>
    );
}

function CorporateSections() {
    return corporateConnection.sections.map(({ id, title, audience, items, references }) => (
        <GuideCard
            key={id}
            id={`corp-${id}`}
            title={title}
            aside={<span className="text-muted text-xs">{audience}</span>}
        >
            <ul className="list-disc space-y-3 pl-5">
                {items.map((item) => (
                    <li key={item}>{item}</li>
                ))}
            </ul>
            {references.length > 0 && (
                <ul
                    aria-label="Официальные источники"
                    className="flex flex-wrap gap-x-4 gap-y-1 text-xs"
                >
                    {corporateReferences(references).map(({ label, url }) => (
                        <li key={url}>
                            <a
                                className="text-accent underline"
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                            >
                                {label}
                            </a>
                        </li>
                    ))}
                </ul>
            )}
        </GuideCard>
    ));
}

function BacklogItems() {
    return backlog.items.map(
        ({ id, title, status, scope, description, requirement, changes, acceptance }) => {
            const item = statuses[status as keyof typeof statuses];
            return (
                <GuideCard
                    key={id}
                    id={`backlog-${id}`}
                    title={title}
                    aside={
                        <Chip size="sm" variant="soft" color={item.color}>
                            {item.label}
                        </Chip>
                    }
                >
                    <p className="text-muted text-xs">{scope}</p>
                    <p>{description}</p>
                    <p>
                        <strong>Требование ИБ</strong> {requirement}
                    </p>
                    {changes.length > 0 && (
                        <details className="border-border rounded-md border px-3 py-2">
                            <summary className="cursor-pointer font-medium">
                                История изменений
                            </summary>
                            <ol className="mt-3 space-y-3">
                                {changes.map(({ date, done, result }) => (
                                    <li key={`${date}-${done}`} className="space-y-1">
                                        <time dateTime={date} className="text-muted text-xs">
                                            {backlogDate.format(new Date(date))}
                                        </time>
                                        <p>
                                            <strong>Что сделано</strong> {done}
                                        </p>
                                        <p>
                                            <strong>Что подтверждено</strong> {result}
                                        </p>
                                    </li>
                                ))}
                            </ol>
                        </details>
                    )}
                    <p>
                        <strong>Готово, когда</strong> {acceptance}
                    </p>
                </GuideCard>
            );
        },
    );
}
