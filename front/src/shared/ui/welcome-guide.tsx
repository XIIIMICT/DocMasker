"use client";

import { Button, Card, Modal } from "@heroui/react";
import { Book, EditPencil, Search, StatsReport } from "iconoir-react";
import { useState } from "react";

/** Decorative artwork only; all controls and surfaces use HeroUI primitives. */
function StepIllustration({ step }: { step: 1 | 2 | 3 }) {
    return (
        <svg
            viewBox="0 0 240 160"
            className="text-foreground mx-auto h-32 w-full min-[40rem]:h-40"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            {step === 1 ? (
                <>
                    <g transform="translate(24 9) rotate(-8 36 42)">
                        <path
                            d="M0 5Q0 0 5 0H51L72 21V83Q72 88 67 88H5Q0 88 0 83Z"
                            className="fill-surface"
                        />
                        <path d="M51 0V21H72" className="fill-accent stroke-accent" />
                        <rect
                            x="10"
                            y="29"
                            width="48"
                            height="18"
                            rx="4"
                            className="fill-accent stroke-accent"
                        />
                        <text
                            x="34"
                            y="42"
                            textAnchor="middle"
                            stroke="none"
                            className="fill-accent-foreground"
                            fontSize="12"
                            fontWeight="700"
                        >
                            DOCX
                        </text>
                        <path d="M12 59H56M12 70H44" className="stroke-muted" />
                    </g>
                    <g transform="translate(136 9) rotate(8 36 42)">
                        <path
                            d="M0 5Q0 0 5 0H51L72 21V83Q72 88 67 88H5Q0 88 0 83Z"
                            className="fill-surface"
                        />
                        <path d="M51 0V21H72" className="fill-accent stroke-accent" />
                        <text
                            x="34"
                            y="42"
                            textAnchor="middle"
                            stroke="none"
                            className="fill-accent"
                            fontSize="13"
                            fontWeight="700"
                        >
                            XLSX
                        </text>
                        <path
                            d="M12 54H60V77H12ZM12 65H60M28 54V77M44 54V77"
                            className="stroke-muted"
                        />
                    </g>
                    <path
                        d="M69 106L57 125V148H183V125L171 106M57 125H99L106 134H134L141 125H183"
                        className="fill-accent-soft stroke-accent"
                    />
                    <path d="M120 105V74M109 94L120 105L131 94" className="stroke-accent" />
                </>
            ) : step === 2 ? (
                <>
                    <path d="M48 9H144L165 30V139H48ZM144 9V30H165" className="fill-surface" />
                    <path d="M64 35H123M64 47H110M64 96H125M64 108H98" className="stroke-muted" />
                    <rect
                        x="63"
                        y="61"
                        width="73"
                        height="16"
                        rx="4"
                        className="fill-accent-soft stroke-accent"
                    />
                    <path d="M60 58H56V80H60M139 58H143V80H139" className="stroke-accent" />
                    <circle cx="169" cy="84" r="24" className="fill-surface" />
                    <path
                        d="M156 84A13 13 0 0 1 169 71M187 102L205 121"
                        className="stroke-accent"
                    />
                    <rect x="82" y="119" width="40" height="31" rx="7" className="fill-surface" />
                    <path d="M92 134L99 141L112 128" className="stroke-accent" />
                    <rect x="135" y="119" width="40" height="31" rx="7" className="fill-surface" />
                    <path d="M147 129L163 141M163 129L147 141" className="stroke-accent" />
                </>
            ) : (
                <>
                    <path d="M27 8H100L118 26V114H27ZM100 8V26H118" className="fill-surface" />
                    <path d="M42 39H98M42 50H83M42 89H92" className="stroke-muted" />
                    <rect
                        x="38"
                        y="62"
                        width="69"
                        height="16"
                        rx="3"
                        className="fill-accent-soft stroke-accent"
                    />
                    <text
                        x="72"
                        y="73"
                        textAnchor="middle"
                        stroke="none"
                        className="fill-accent"
                        fontSize="10"
                        fontWeight="700"
                    >
                        [PERSON_1]
                    </text>
                    <path d="M141 21H194L211 38V117H141ZM194 21V38H211" className="fill-surface" />
                    <text
                        x="174"
                        y="59"
                        textAnchor="middle"
                        stroke="none"
                        className="fill-accent"
                        fontSize="13"
                        fontWeight="700"
                    >
                        YAML
                    </text>
                    <path d="M151 76H195M151 89H181" className="stroke-muted" />
                    <rect
                        x="78"
                        y="103"
                        width="91"
                        height="48"
                        rx="9"
                        className="fill-accent-soft stroke-accent"
                    />
                    <path d="M122 103V117M119 110H125" className="stroke-accent" />
                    <text
                        x="123"
                        y="138"
                        textAnchor="middle"
                        stroke="none"
                        className="fill-accent"
                        fontSize="14"
                        fontWeight="700"
                    >
                        ZIP
                    </text>
                    <circle cx="192" cy="134" r="20" className="fill-surface" />
                    <path
                        d="M192 122V140M184 133L192 141L200 133M183 147H201"
                        className="stroke-accent"
                    />
                </>
            )}
        </svg>
    );
}

const STEPS = [
    {
        step: 1,
        title: "Загрузите",
        description: "Выберите формат и документ",
        detail: "Word или Excel · Маскировка или демаскировка",
    },
    {
        step: 2,
        title: "Проверьте",
        description: "Примите, отклоните или измените фрагменты",
        detail: "Нажмите на карточку, чтобы перейти к найденному месту.",
    },
    {
        step: 3,
        title: "Сохраните",
        description: "Документ, ключи или комплект ZIP",
        detail: "Просмотрите результат и статистику. Доступны печать и подготовка письма.",
    },
] as const;

const FEATURES = [
    {
        Icon: Search,
        title: "Поиск по документу",
        detail: "Находите все вхождения без учёта регистра.",
    },
    {
        Icon: EditPencil,
        title: "Ручная корректировка",
        detail: "Уточняйте границы и тип. Изменение границ не принимает правку.",
    },
    {
        Icon: Book,
        title: "Заявка в словарь",
        detail: "В карточке организации: «Предложить в словарь». Правило одобряет администратор.",
    },
    {
        Icon: StatsReport,
        title: "Статистика обработки",
        detail: "Сравните автоматические находки и ручные исправления на шаге 3.",
    },
];

export function WelcomeGuide() {
    const [open, setOpen] = useState(true);
    return (
        <Modal isOpen={open} onOpenChange={setOpen}>
            <Button size="sm" variant="tertiary" className="shrink-0" onPress={() => setOpen(true)}>
                <Book className="size-4" aria-hidden="true" />
                Инструкция
            </Button>
            <Modal.Backdrop>
                <Modal.Container
                    size="lg"
                    scroll="inside"
                    className="w-full max-w-[68rem] p-3 min-[40rem]:p-8"
                >
                    <Modal.Dialog className="w-full max-w-[64rem]">
                        <Modal.CloseTrigger aria-label="Закрыть инструкцию" />
                        <Modal.Header className="pr-10">
                            <Modal.Heading className="text-xl min-[40rem]:text-2xl">
                                Каштанка: от документа к безопасной копии
                            </Modal.Heading>
                            <p className="text-muted text-sm">
                                Три шага — все решения под вашим контролем
                            </p>
                        </Modal.Header>
                        <Modal.Body className="flex flex-col gap-5">
                            <div className="grid gap-3 min-[48rem]:grid-cols-3">
                                {STEPS.map(({ step, title, description, detail }) => (
                                    <Card key={step} variant="secondary">
                                        <Card.Content className="gap-2 text-center">
                                            <StepIllustration step={step} />
                                            <Card.Title className="text-lg">
                                                <span className="text-accent">{step}.</span> {title}
                                            </Card.Title>
                                            <p className="text-sm font-medium">{description}</p>
                                            <Card.Description>{detail}</Card.Description>
                                        </Card.Content>
                                    </Card>
                                ))}
                            </div>
                            <div className="grid gap-4 min-[40rem]:grid-cols-2 min-[64rem]:grid-cols-4">
                                {FEATURES.map(({ Icon, title, detail }) => (
                                    <div key={title} className="flex items-start gap-3">
                                        <Icon
                                            className="text-accent size-7 shrink-0"
                                            aria-hidden="true"
                                        />
                                        <div>
                                            <p className="text-sm font-semibold">{title}</p>
                                            <p className="text-muted mt-1 text-xs">{detail}</p>
                                        </div>
                                    </div>
                                ))}
                            </div>
                            <p className="text-muted text-sm">
                                Сохраните ключи отдельно — они позволяют восстановить исходные
                                значения. Для восстановления выберите «Демаскировка» и загрузите
                                документ вместе с его ключами YAML.
                            </p>
                        </Modal.Body>
                        <Modal.Footer className="flex-wrap">
                            <Button slot="close" variant="secondary">
                                Закрыть
                            </Button>
                            <Button slot="close" variant="primary">
                                Понятно, начать работу
                            </Button>
                        </Modal.Footer>
                    </Modal.Dialog>
                </Modal.Container>
            </Modal.Backdrop>
        </Modal>
    );
}
