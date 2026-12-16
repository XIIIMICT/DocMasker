"use client";

import { Card, Chip, Table, Tabs } from "@heroui/react";
import type { ReactNode } from "react";

import { SecurityHelp } from "./security-help";

import mascotStyles from "./capabilities-mascot.module.css";

export type HelpTab = "capabilities" | "history" | "security";

import guide from "@/shared/help/guide.ru.json";
import {
    publicReleases,
    releaseHistory,
    type ReleaseChanges,
    type ReleaseHistoryData,
} from "@/shared/help/release-history";
import {
    Book,
    Search,
    EditPencil,
    StatsReport,
    Key,
    Download,
    Clock,
    InfoCircle,
    Plus,
    CheckCircle,
    Page,
    Table2Columns,
    Building,
    User,
    MapPin,
    CreditCard,
    Coins,
    Phone,
    Mail,
    Link,
    Settings,
} from "@/shared/ui/icons";

const SECTION_ICONS: Record<string, typeof Book> = {
    choose: Settings,
    review: EditPencil,
    dictionary: Book,
    result: Download,
    "excel-calculations": StatsReport,
    restore: Key,
};
const TYPE_ICONS: Record<string, typeof Book> = {
    organization: Building,
    person: User,
    address: MapPin,
    snils: CreditCard,
    amount: Coins,
    phone: Phone,
    email: Mail,
    link: Link,
    passport_ru: Page,
    bank_details: CreditCard,
};

/** Decorative line icons supplement readable labels; theme colors stay semantic. */
function Caption({ icon: Icon, children }: { icon: typeof Book; children: ReactNode }) {
    return (
        <span className="inline-flex min-w-0 items-start gap-2">
            <Icon
                className="text-accent mt-0.5 size-4 shrink-0"
                aria-hidden="true"
                focusable="false"
            />
            <span className="min-w-0">{children}</span>
        </span>
    );
}

export function ReleaseChangesList({ changes }: { changes: ReleaseChanges }) {
    const groups = [
        ["Добавлено", changes.added, Plus],
        ["Изменено", changes.improved, StatsReport],
        ["Исправлено", changes.fixed, CheckCircle],
        ["Что важно знать", changes.important, InfoCircle],
    ] as const;
    return (
        <div className="flex flex-col gap-3">
            {groups
                .filter(([, items]) => items.length)
                .map(([title, items, Icon]) => (
                    <section key={title} className="min-w-0">
                        <h4 className="text-sm font-semibold">
                            <Caption icon={Icon}>{title}</Caption>
                        </h4>
                        <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                            {items.map((text) => (
                                <li key={text} className="[overflow-wrap:anywhere]">
                                    {text}
                                </li>
                            ))}
                        </ul>
                    </section>
                ))}
        </div>
    );
}

export function ReleaseHistoryView({ history = releaseHistory }: { history?: ReleaseHistoryData }) {
    const releases = publicReleases(history);
    return (
        <div className="text-foreground flex min-w-0 flex-col gap-4">
            <section aria-label="Опубликованные релизы" className="flex flex-col gap-3">
                <h3 className="text-lg font-semibold">
                    <Caption icon={Clock}>История релизов</Caption>
                </h3>
                {releases.length ? (
                    releases.map((entry, index) => (
                        <Card
                            key={entry.version}
                            variant="secondary"
                            aria-label={`Версия ${entry.version}`}
                        >
                            <Card.Header>
                                <div className="flex flex-wrap items-center gap-2">
                                    <Card.Title>Версия {entry.version}</Card.Title>
                                    {index === 0 ? (
                                        <Chip size="sm" variant="soft" color="accent">
                                            Последний релиз
                                        </Chip>
                                    ) : null}
                                </div>
                                <Card.Description>
                                    <time dateTime={entry.releasedAt}>
                                        {new Intl.DateTimeFormat("ru-RU", {
                                            dateStyle: "long",
                                            timeZone: "UTC",
                                        }).format(new Date(entry.releasedAt))}
                                    </time>
                                </Card.Description>
                            </Card.Header>
                            <Card.Content>
                                <h4 className="mb-2 font-semibold">{entry.title}</h4>
                                <ReleaseChangesList changes={entry} />
                            </Card.Content>
                        </Card>
                    ))
                ) : (
                    <p className="text-muted text-sm">
                        Подтверждённые версия и дата выпуска ещё не внесены. Опубликованная история
                        пока пуста.
                    </p>
                )}
            </section>
        </div>
    );
}

function Example({ source, why, operator }: { source: string; why: string; operator: string }) {
    return (
        <div className="flex flex-col gap-1 text-sm">
            <p>
                <strong>В документе:</strong>{" "}
                <span className="[overflow-wrap:anywhere]">{source}</span>
            </p>
            <p>
                <strong>Почему найдено:</strong> {why}
            </p>
            <p>
                <strong>Что увидит оператор:</strong> {operator}
            </p>
        </div>
    );
}

export function CapabilitiesGuide() {
    return (
        <div
            className="text-foreground @container flex min-w-0 flex-col gap-6"
            aria-label="Руководство по возможностям"
        >
            <section className={mascotStyles.header}>
                <picture className={mascotStyles.scene} aria-hidden="true">
                    <source
                        media="(prefers-reduced-motion: no-preference)"
                        type="image/webp"
                        srcSet="/kashtanka-walk.webp"
                    />
                    <img
                        src="/kashtanka-auth.jpg"
                        alt=""
                        width={1254}
                        height={1254}
                        className={mascotStyles.image}
                    />
                </picture>
                <h3 className="text-lg font-semibold">Что умеет Каштанка</h3>
                <p className="text-sm">{guide.intro}</p>
            </section>
            <section className="flex min-w-0 flex-col gap-3">
                <h3 className="text-lg font-semibold">
                    <Caption icon={Page}>Форматы и режимы</Caption>
                </h3>
                <div className="hidden @min-[54rem]:block">
                    <Table>
                        <Table.ScrollContainer>
                            <Table.Content
                                aria-label="Форматы и режимы"
                                className="w-full table-fixed"
                            >
                                <Table.Header>
                                    <Table.Column isRowHeader className="w-[12%] whitespace-normal">
                                        Формат
                                    </Table.Column>
                                    <Table.Column className="w-[30%] whitespace-normal">
                                        Маскировка
                                    </Table.Column>
                                    <Table.Column className="w-[28%] whitespace-normal">
                                        Восстановление
                                    </Table.Column>
                                    <Table.Column className="w-[30%] whitespace-normal">
                                        Ограничения
                                    </Table.Column>
                                </Table.Header>
                                <Table.Body>
                                    {guide.formats.map((item) => (
                                        <Table.Row key={item.name} id={item.name}>
                                            <Table.Cell className="align-top [overflow-wrap:anywhere] whitespace-normal">
                                                <Caption
                                                    icon={
                                                        item.name.startsWith("Excel")
                                                            ? Table2Columns
                                                            : Page
                                                    }
                                                >
                                                    {item.name}
                                                </Caption>
                                            </Table.Cell>
                                            <Table.Cell className="align-top [overflow-wrap:anywhere] whitespace-normal">
                                                {item.mask}
                                            </Table.Cell>
                                            <Table.Cell className="align-top [overflow-wrap:anywhere] whitespace-normal">
                                                {item.restore}
                                            </Table.Cell>
                                            <Table.Cell className="align-top [overflow-wrap:anywhere] whitespace-normal">
                                                {item.limits}
                                            </Table.Cell>
                                        </Table.Row>
                                    ))}
                                </Table.Body>
                            </Table.Content>
                        </Table.ScrollContainer>
                    </Table>
                </div>
                <div className="flex flex-col gap-3 @min-[54rem]:hidden">
                    {guide.formats.map((item) => (
                        <Card key={item.name} variant="secondary">
                            <Card.Header>
                                <Card.Title>
                                    <Caption
                                        icon={item.name.startsWith("Excel") ? Table2Columns : Page}
                                    >
                                        {item.name}
                                    </Caption>
                                </Card.Title>
                            </Card.Header>
                            <Card.Content className="gap-3 text-sm">
                                <p>
                                    <strong>Маскировка:</strong> {item.mask}
                                </p>
                                <p>
                                    <strong>Восстановление:</strong> {item.restore}
                                </p>
                                <p className="text-muted">
                                    <strong>Ограничения:</strong> {item.limits}
                                </p>
                            </Card.Content>
                        </Card>
                    ))}
                </div>
                <p className="text-muted text-sm">{guide.unsupported}</p>
            </section>
            <section className="flex min-w-0 flex-col gap-3">
                <h3 className="text-lg font-semibold">
                    <Caption icon={Search}>Что ищем и по каким признакам</Caption>
                </h3>
                <p className="text-muted text-sm">
                    Только доступные в текущем формате типы можно включить на шаге 1. В таблице —
                    действующие правила и их ограничения; наличие признака ещё требует проверки
                    оператором.
                </p>
                <div className="hidden @min-[64rem]:block">
                    <Table>
                        <Table.ScrollContainer>
                            <Table.Content
                                aria-label="Типы данных и признаки"
                                className="w-full table-fixed"
                            >
                                <Table.Header>
                                    <Table.Column isRowHeader className="w-[15%] whitespace-normal">
                                        Тип данных
                                    </Table.Column>
                                    <Table.Column className="w-[12%] whitespace-normal">
                                        Word
                                    </Table.Column>
                                    <Table.Column className="w-[13%] whitespace-normal">
                                        Excel
                                    </Table.Column>
                                    <Table.Column className="w-[20%] whitespace-normal">
                                        Как распознаётся
                                    </Table.Column>
                                    <Table.Column className="w-[24%] whitespace-normal">
                                        Пример и результат
                                    </Table.Column>
                                    <Table.Column className="w-[16%] whitespace-normal">
                                        Что может пропустить
                                    </Table.Column>
                                </Table.Header>
                                <Table.Body>
                                    {guide.types.map((item) => (
                                        <Table.Row key={item.id} id={item.id}>
                                            <Table.Cell className="align-top [overflow-wrap:anywhere] whitespace-normal">
                                                <Caption icon={TYPE_ICONS[item.id] ?? Page}>
                                                    {item.name}
                                                </Caption>
                                            </Table.Cell>
                                            <Table.Cell className="align-top [overflow-wrap:anywhere] whitespace-normal">
                                                {item.word}
                                            </Table.Cell>
                                            <Table.Cell className="align-top [overflow-wrap:anywhere] whitespace-normal">
                                                {item.excel}
                                            </Table.Cell>
                                            <Table.Cell className="align-top [overflow-wrap:anywhere] whitespace-normal">
                                                {item.signals}
                                            </Table.Cell>
                                            <Table.Cell className="align-top [overflow-wrap:anywhere] whitespace-normal">
                                                <Example {...item} />
                                            </Table.Cell>
                                            <Table.Cell className="align-top [overflow-wrap:anywhere] whitespace-normal">
                                                {item.missed}
                                            </Table.Cell>
                                        </Table.Row>
                                    ))}
                                </Table.Body>
                            </Table.Content>
                        </Table.ScrollContainer>
                    </Table>
                </div>
                <div className="flex flex-col gap-3 @min-[64rem]:hidden">
                    {guide.types.map((item) => (
                        <Card key={item.id} variant="secondary">
                            <Card.Header>
                                <Card.Title>
                                    <Caption icon={TYPE_ICONS[item.id] ?? Page}>
                                        {item.name}
                                    </Caption>
                                </Card.Title>
                            </Card.Header>
                            <Card.Content className="gap-2 text-sm">
                                <p>
                                    <strong>Word:</strong> {item.word}
                                </p>
                                <p>
                                    <strong>Excel:</strong> {item.excel}
                                </p>
                                <p>
                                    <strong>Как распознаётся:</strong> {item.signals}
                                </p>
                                <Example {...item} />
                                <p className="text-muted">
                                    <strong>Что может пропустить:</strong> {item.missed}
                                </p>
                            </Card.Content>
                        </Card>
                    ))}
                </div>
                <Card variant="secondary">
                    <Card.Header>
                        <Card.Title>Суммы: не путайте с датами, номерами и ставками</Card.Title>
                    </Card.Header>
                    <Card.Content className="gap-2">
                        {guide.moneyCounterexamples.map((item) => (
                            <p key={item.source} className="text-sm">
                                <strong>{item.source}</strong> → {item.why}
                            </p>
                        ))}
                    </Card.Content>
                </Card>
            </section>
            {guide.sections.map((section) => (
                <section key={section.id} className="flex min-w-0 flex-col gap-3">
                    <h3 className="text-lg font-semibold">
                        <Caption icon={SECTION_ICONS[section.id] ?? Book}>{section.title}</Caption>
                    </h3>
                    {section.paragraphs.map((text) => (
                        <p key={text} className="text-sm [overflow-wrap:anywhere]">
                            {text}
                        </p>
                    ))}
                </section>
            ))}
            <Card variant="secondary" aria-label="Храните ключи отдельно">
                <Card.Header>
                    <Card.Title>
                        <Caption icon={Key}>Храните ключи отдельно</Caption>
                    </Card.Title>
                </Card.Header>
                <Card.Content className="gap-3">
                    {guide.warnings.map((text) => (
                        <p key={text} className="text-sm font-semibold">
                            {text}
                        </p>
                    ))}
                </Card.Content>
            </Card>
        </div>
    );
}

export function HelpCenter({
    tab,
    onTabChange,
}: {
    tab: HelpTab;
    onTabChange: (value: HelpTab) => void;
}) {
    return (
        <Tabs
            selectedKey={tab}
            onSelectionChange={(key) => {
                if (key === "capabilities" || key === "history" || key === "security")
                    onTabChange(key);
            }}
            className="min-w-0"
        >
            <Tabs.ListContainer className="max-w-full">
                <Tabs.List aria-label="Разделы справки" className="w-full">
                    <Tabs.Tab
                        id="capabilities"
                        aria-label="Что умеет Каштанка"
                        className="min-w-0 flex-1 basis-0 gap-1 px-2 text-center whitespace-normal min-[30rem]:gap-2 min-[30rem]:px-3"
                    >
                        <Book className="size-4 shrink-0" aria-hidden="true" />
                        <span className="min-[30rem]:hidden">Функции</span>
                        <span className="hidden min-[30rem]:inline">Что умеет Каштанка</span>
                        <Tabs.Indicator />
                    </Tabs.Tab>
                    <Tabs.Tab
                        aria-label="История релизов"
                        id="history"
                        className="min-w-0 flex-1 basis-0 gap-1 px-2 text-center whitespace-normal min-[30rem]:gap-2 min-[30rem]:px-3"
                    >
                        <Clock className="size-4 shrink-0" aria-hidden="true" />
                        <span className="min-[30rem]:hidden">Релизы</span>
                        <span className="hidden min-[30rem]:inline">История релизов</span>
                        <Tabs.Indicator />
                    </Tabs.Tab>
                    <Tabs.Tab
                        id="security"
                        className="min-w-0 flex-1 basis-0 gap-1 px-2 text-center whitespace-normal min-[30rem]:gap-2 min-[30rem]:px-3"
                    >
                        <InfoCircle className="size-4 shrink-0" aria-hidden="true" />
                        ИБ
                        <Tabs.Indicator />
                    </Tabs.Tab>
                </Tabs.List>
            </Tabs.ListContainer>
            <Tabs.Panel id="capabilities" className="min-w-0 pt-4">
                <CapabilitiesGuide />
            </Tabs.Panel>
            <Tabs.Panel id="history" className="min-w-0 pt-4">
                <ReleaseHistoryView />
            </Tabs.Panel>
            <Tabs.Panel id="security" className="min-w-0 pt-4">
                <SecurityHelp />
            </Tabs.Panel>
        </Tabs>
    );
}
